import { prisma } from "../db";
import { type Actor, requireAdmin, systemActor } from "../actor";
import { AppError } from "../errors";
import { logActivity } from "../activity";
import { getSettings, updateSettings } from "./settings";

export const FOLLOW_UP_SEQUENCE_NAME = "Follow-ups after a first email";

/** The standard follow-ups: day 3 and day 7 after the first email, threaded, stopping on any reply. */
const DEFAULT_STEPS = [
  {
    stepNo: 1,
    delayDays: 0,
    subject: "(your approved first email)",
    bodyTemplate: "<p>Step 1 is the first email you approve. It is never written from here.</p>",
    mode: "rich" as const,
    threaded: false,
  },
  {
    stepNo: 2,
    delayDays: 3,
    subject: "",
    bodyTemplate: "<p>Hi {{first_name|there}},</p><p>Just bringing this back to the top of your inbox. Would a quick call next week be useful?</p>",
    mode: "rich" as const,
    threaded: true,
  },
  {
    stepNo: 3,
    delayDays: 4,
    subject: "",
    bodyTemplate: "<p>Hi {{first_name|there}},</p><p>I'll leave it here for now. If extra hands on web or AI projects ever help, just reply to this email and I'll pick it up.</p>",
    mode: "rich" as const,
    threaded: true,
  },
];

/** The sequence used for follow-ups after an approved first email; made on first use. */
export async function followUpSequenceId(): Promise<string> {
  const settings = await getSettings();
  if (settings.followUpSequenceId) {
    const s = await prisma.sequence.findFirst({ where: { id: settings.followUpSequenceId, deletedAt: null } });
    if (s) return s.id;
  }
  const existing = await prisma.sequence.findFirst({ where: { name: FOLLOW_UP_SEQUENCE_NAME, deletedAt: null } });
  const id =
    existing?.id ??
    (
      await prisma.sequence.create({
        data: {
          name: FOLLOW_UP_SEQUENCE_NAME,
          description:
            "Added when you approve a first email with follow-ups on. Step 1 is that email; steps 2 and 3 are written 24 hours before they're due and wait for approval. Edit the wording here. Stops on any reply, bounce or unsubscribe.",
          draftLeadHours: 24,
          stopOnReply: true,
          steps: { create: DEFAULT_STEPS },
        },
      })
    ).id;
  await updateSettings(systemActor, { followUpSequenceId: id });
  return id;
}

/**
 * Attach follow-ups to a first email that was just approved: enroll the contact in the follow-up sequence
 * with this email as step 1. The next step is timed from when this email actually sends. Returns why not
 * when it can't (already in a sequence, company already in one, a reply, part of a sequence already).
 */
export async function attachFollowUps(actor: Actor, draftId: string, sequenceId?: string | null): Promise<{ added: boolean; reason?: string; sequenceId?: string }> {
  requireAdmin(actor, "add follow-ups");
  const d = await prisma.emailDraft.findUnique({ where: { id: draftId }, include: { contact: true } });
  if (!d) throw new AppError("not_found", "Email not found");
  if (d.enrollmentId) return { added: false, reason: "this email is already part of a sequence" };
  if (d.inReplyToId && !d.isCold) return { added: false, reason: "replies don't get follow-ups" };
  const seqId = sequenceId || (await followUpSequenceId());
  const seq = await prisma.sequence.findFirst({ where: { id: seqId, deletedAt: null }, include: { steps: { orderBy: { stepNo: "asc" } } } });
  if (!seq || seq.steps.length < 2) return { added: false, reason: "the follow-up sequence has no follow-up steps" };
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('enroll'))`;
    const c = d.contact;
    if (c.unsubscribed || c.emailStatus === "bounced" || c.emailStatus === "invalid") return { added: false, reason: `contact is ${c.unsubscribed ? "unsubscribed" : c.emailStatus}` };
    const prior = await tx.enrollment.findUnique({ where: { contactId_sequenceId: { contactId: c.id, sequenceId: seq.id } } });
    if (prior) return { added: false, reason: "this contact already had these follow-ups" };
    if (c.companyId) {
      const running = await tx.enrollment.findFirst({
        where: { status: { in: ["active", "paused"] }, contact: { companyId: c.companyId } },
        include: { contact: { select: { firstName: true, email: true } }, sequence: { select: { name: true } } },
      });
      if (running) return { added: false, reason: `company already in a sequence (${running.contact.firstName ?? running.contact.email}, "${running.sequence.name}")` };
    }
    const e = await tx.enrollment.create({
      data: { contactId: c.id, sequenceId: seq.id, mailboxId: d.mailboxId, currentStep: 1, status: "active", nextSendAt: null, enrolledBy: actor.name },
    });
    await tx.emailDraft.update({ where: { id: d.id }, data: { enrollmentId: e.id, stepNo: 1 } });
    const later = seq.steps.slice(1).reduce<number[]>((acc, s) => [...acc, (acc.at(-1) ?? 0) + s.delayDays], []);
    await logActivity(tx, actor, "enroll", "sequence", seq.id, null, { contactId: c.id, via: "approval", draftId: d.id, followUpDays: later });
    return { added: true, sequenceId: seq.id };
  });
}
