import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "../db";
import { type Actor, requireAdmin, requireScope, systemActor } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { hhmm } from "../email/timezone";
import { requestApproval } from "./approvals";

const DAY = 86_400_000;

const stepInput = z.object({
  delayDays: z.coerce.number().int().min(0).max(90),
  sendTime: z.string().regex(/^\d{1,2}:\d{2}$/, "Use HH:MM").optional().nullable().transform((v) => v || null),
  subject: z.string().trim().max(200).default(""),
  bodyTemplate: z.string().min(1, "Each step needs a body"),
  mode: z.enum(["plain", "rich"]).default("plain"),
  threaded: z.boolean().default(true),
});

export const sequenceInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional().nullable(),
  mailboxId: z.string().optional().nullable(),
  draftLeadHours: z.coerce.number().int().min(1).max(168).default(24),
  stopOnReply: z.boolean().default(true),
  steps: z.array(stepInput).min(1).max(8),
});

export const enrollInput = z.object({
  sequenceId: z.string(),
  contactIds: z.array(z.string()).min(1).max(500),
  mailboxId: z.string().optional().nullable(),
  /** first step not before this instant (ISO); default now */
  startAt: z.string().optional().nullable(),
});

function checkSteps(steps: z.infer<typeof stepInput>[]) {
  steps.forEach((s, i) => {
    if (i === 0 && !s.subject) throw new AppError("bad_request", "The first step needs a subject");
    if (i > 0 && !s.threaded && !s.subject) throw new AppError("bad_request", `Step ${i + 1} needs a subject or must be a threaded follow-up`);
    if (s.sendTime) hhmm(s.sendTime);
  });
}

export async function listSequences(actor: Actor) {
  requireScope(actor, "read");
  const rows = await prisma.sequence.findMany({
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" },
    include: { steps: { orderBy: { stepNo: "asc" } }, _count: { select: { enrollments: true } } },
  });
  const counts = await prisma.enrollment.groupBy({ by: ["sequenceId", "status"], _count: true });
  return rows.map((s) => ({
    ...s,
    stats: Object.fromEntries(counts.filter((c) => c.sequenceId === s.id).map((c) => [c.status, c._count])),
  }));
}

export async function getSequence(actor: Actor, id: string) {
  requireScope(actor, "read");
  const s = await prisma.sequence.findFirst({
    where: { id, deletedAt: null },
    include: {
      steps: { orderBy: { stepNo: "asc" } },
      enrollments: {
        orderBy: { createdAt: "desc" },
        take: 500,
        include: { contact: { include: { company: true } }, mailbox: { select: { address: true } } },
      },
    },
  });
  if (!s) notFound("Sequence");
  return s;
}

export async function createSequence(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = sequenceInput.parse(input);
  checkSteps(data.steps);
  return prisma.$transaction(async (tx) => {
    const s = await tx.sequence.create({
      data: {
        name: data.name,
        description: data.description,
        mailboxId: data.mailboxId || null,
        draftLeadHours: data.draftLeadHours,
        stopOnReply: data.stopOnReply,
        steps: { create: data.steps.map((st, i) => ({ ...st, stepNo: i + 1 })) },
      },
      include: { steps: true },
    });
    await logActivity(tx, actor, "create", "sequence", s.id, null, { name: s.name, steps: s.steps.length });
    return s;
  });
}

/** Steps are replaced as a whole. Enrollments keep their place by step number. */
export async function updateSequence(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const data = sequenceInput.parse(input);
  checkSteps(data.steps);
  const before = await prisma.sequence.findFirst({ where: { id, deletedAt: null }, include: { steps: true } });
  if (!before) notFound("Sequence");
  return prisma.$transaction(async (tx) => {
    await tx.sequenceStep.deleteMany({ where: { sequenceId: id } });
    const s = await tx.sequence.update({
      where: { id },
      data: {
        name: data.name,
        description: data.description,
        mailboxId: data.mailboxId || null,
        draftLeadHours: data.draftLeadHours,
        stopOnReply: data.stopOnReply,
        steps: { create: data.steps.map((st, i) => ({ ...st, stepNo: i + 1 })) },
      },
      include: { steps: { orderBy: { stepNo: "asc" } } },
    });
    await logActivity(tx, actor, "update", "sequence", id, { name: before.name, steps: before.steps.length }, { name: s.name, steps: s.steps.length });
    return s;
  });
}

export async function setSequenceStatus(actor: Actor, id: string, status: "active" | "paused") {
  requireAdmin(actor, "pause or resume sequences");
  return prisma.$transaction(async (tx) => {
    const s = await tx.sequence.update({ where: { id }, data: { status } });
    await logActivity(tx, actor, status === "paused" ? "pause" : "resume", "sequence", id, null, { status });
    return s;
  });
}

export async function deleteSequence(actor: Actor, id: string) {
  requireAdmin(actor, "delete sequences");
  return prisma.$transaction(async (tx) => {
    await tx.sequence.update({ where: { id }, data: { deletedAt: new Date(), status: "paused" } });
    const active = await tx.enrollment.findMany({ where: { sequenceId: id, status: { in: ["active", "paused"] } }, select: { id: true } });
    for (const e of active) await stopEnrollmentTx(tx, e.id, "stopped", "Sequence deleted");
    await logActivity(tx, actor, "delete", "sequence", id, null, null);
  });
}

/**
 * Enroll contacts. Admins enroll directly; Claude and members create an approval
 * (the spec: enrolling contacts always waits for the owner).
 */
export async function enrollContacts(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = enrollInput.parse(input);
  const seq = await prisma.sequence.findFirst({ where: { id: data.sequenceId, deletedAt: null }, include: { steps: true } });
  if (!seq) notFound("Sequence");
  if (!(actor.type === "user" && actor.role === "admin")) {
    const approval = await requestApproval(actor, "enroll_in_sequence", {
      sequenceId: seq.id,
      sequenceName: seq.name,
      contactIds: data.contactIds,
      mailboxId: data.mailboxId ?? null,
      startAt: data.startAt ?? null,
    });
    return { approvalId: approval.id, status: "pending_approval" as const, enrolled: 0, skipped: [] as { contactId: string; reason: string }[] };
  }
  return enrollNow(actor, data);
}

export async function enrollNow(actor: Actor, data: z.infer<typeof enrollInput>) {
  const mailboxId = data.mailboxId || (await prisma.sequence.findUnique({ where: { id: data.sequenceId }, select: { mailboxId: true } }))?.mailboxId || null;
  if (!mailboxId) throw new AppError("rule_violation", "Pick a sending mailbox for this sequence first");
  const startAt = data.startAt ? new Date(data.startAt) : new Date();
  if (Number.isNaN(startAt.getTime())) throw new AppError("bad_request", "Invalid start time");
  const contacts = await prisma.contact.findMany({ where: { id: { in: data.contactIds } } });
  const existing = await prisma.enrollment.findMany({ where: { sequenceId: data.sequenceId, contactId: { in: data.contactIds } } });
  const skipped: { contactId: string; reason: string }[] = [];
  let enrolled = 0;
  await prisma.$transaction(async (tx) => {
    // one company, one running sequence: serialise enrollments so two approvals can't both get in
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('enroll'))`;
    const companyIds = [...new Set(contacts.map((c) => c.companyId).filter((x): x is string => !!x))];
    const busyCompanies = new Map<string, string>(); // company id -> why
    if (companyIds.length) {
      const running = await tx.enrollment.findMany({
        where: { status: { in: ["active", "paused"] }, contact: { companyId: { in: companyIds } } },
        select: { contact: { select: { companyId: true, firstName: true, lastName: true, email: true } }, sequence: { select: { name: true } } },
      });
      for (const r of running) {
        const who = [r.contact.firstName, r.contact.lastName].filter(Boolean).join(" ") || r.contact.email || "a colleague";
        busyCompanies.set(r.contact.companyId!, `company already in a sequence (${who}, "${r.sequence.name}")`);
      }
    }
    for (const id of data.contactIds) {
      const c = contacts.find((x) => x.id === id);
      const reason = !c || c.deletedAt
        ? "not found"
        : !c.email
          ? "no email"
          : c.unsubscribed
            ? "unsubscribed"
            : c.emailStatus === "bounced" || c.emailStatus === "invalid"
              ? c.emailStatus
              : existing.some((e) => e.contactId === id)
                ? "already enrolled"
                : c.companyId && busyCompanies.has(c.companyId)
                  ? busyCompanies.get(c.companyId)!
                  : null;
      if (reason) {
        skipped.push({ contactId: id, reason });
        continue;
      }
      if (c!.companyId) busyCompanies.set(c!.companyId, "company already in a sequence (another contact in this batch)");
      await tx.enrollment.create({
        data: { contactId: id, sequenceId: data.sequenceId, mailboxId, currentStep: 1, status: "active", nextSendAt: startAt, enrolledBy: actor.name },
      });
      enrolled++;
    }
    await logActivity(tx, actor, "enroll", "sequence", data.sequenceId, null, { enrolled, skipped: skipped.length, startAt });
  });
  return { enrolled, skipped, status: "enrolled" as const };
}

export async function setEnrollmentStatus(actor: Actor, id: string, status: "active" | "paused" | "stopped") {
  requireAdmin(actor, "change enrollments");
  const e = await prisma.enrollment.findUnique({ where: { id } });
  if (!e) notFound("Enrollment");
  return prisma.$transaction(async (tx) => {
    if (status === "stopped") await stopEnrollmentTx(tx, id, "stopped", `Stopped by ${actor.name}`);
    else {
      if (status === "active" && e.status !== "paused" && e.status !== "active") {
        throw new AppError("rule_violation", `This enrollment is ${e.status}; it can't be restarted`);
      }
      const resumeAt = status === "active" && e.nextSendAt && e.nextSendAt < new Date() ? new Date() : e.nextSendAt;
      await tx.enrollment.update({ where: { id }, data: { status, nextSendAt: resumeAt } });
    }
    await logActivity(tx, actor, status, "enrollment", id, { status: e.status }, { status });
    return tx.enrollment.findUnique({ where: { id } });
  });
}

/** End an enrollment and cancel its unsent step emails. */
export async function stopEnrollmentTx(tx: Tx, enrollmentId: string, status: string, reason: string) {
  await tx.enrollment.update({ where: { id: enrollmentId }, data: { status, stopReason: reason, nextSendAt: null } });
  await tx.emailDraft.updateMany({
    where: { enrollmentId, status: { in: ["draft", "pending_approval", "approved", "scheduled"] } },
    data: { status: "rejected", rejectionComment: reason, scheduledAt: null },
  });
  await tx.approval.updateMany({
    where: { action: "send_email", status: "pending", payload: { path: ["enrollmentId"], equals: enrollmentId } },
    data: { status: "rejected", comment: reason, decidedAt: new Date() },
  });
}

/** Stop every running enrollment for a contact (reply, bounce, unsubscribe). */
export async function stopContactEnrollments(tx: Tx, contactId: string, status: "replied" | "bounced" | "unsubscribed", reason: string, onlyStopOnReply = false) {
  const list = await tx.enrollment.findMany({
    where: { contactId, status: { in: ["active", "paused"] }, ...(onlyStopOnReply ? { sequence: { stopOnReply: true } } : {}) },
    select: { id: true },
  });
  for (const e of list) await stopEnrollmentTx(tx, e.id, status, reason);
  return list.length;
}

/** After a step is sent, move the enrollment to the next step (or finish it). */
export async function advanceEnrollment(tx: Tx, enrollmentId: string, sentStepNo: number, sentAt: Date) {
  const e = await tx.enrollment.findUnique({ where: { id: enrollmentId }, include: { sequence: { include: { steps: { orderBy: { stepNo: "asc" } } } } } });
  if (!e || e.status !== "active") return;
  const next = e.sequence.steps.find((s) => s.stepNo > sentStepNo);
  if (!next) {
    await tx.enrollment.update({ where: { id: enrollmentId }, data: { status: "completed", nextSendAt: null, currentStep: sentStepNo } });
    return;
  }
  await tx.enrollment.update({
    where: { id: enrollmentId },
    data: { currentStep: next.stepNo, nextSendAt: new Date(sentAt.getTime() + next.delayDays * DAY) },
  });
}

/**
 * Worker job: for each active enrollment whose next step is due within the
 * sequence's lead time, write that step's email and put it in the approval queue
 * with the planned time. Nothing sends until an admin approves it.
 */
export async function generateDueSteps(opts: { now?: Date; limit?: number } = {}) {
  const now = opts.now ?? new Date();
  const candidates = await prisma.enrollment.findMany({
    where: {
      status: "active",
      nextSendAt: { not: null, lte: new Date(now.getTime() + 7 * DAY) },
      sequence: { status: "active", deletedAt: null },
    },
    include: {
      sequence: { include: { steps: { orderBy: { stepNo: "asc" } } } },
      contact: true,
      emails: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
    },
    take: opts.limit ?? 200,
  });
  const created: string[] = [];
  for (const e of candidates) {
    if (e.nextSendAt!.getTime() > now.getTime() + e.sequence.draftLeadHours * 3600_000) continue;
    const step = e.sequence.steps.find((s) => s.stepNo === e.currentStep);
    if (!step) continue;
    if (e.emails.some((m) => m.stepNo === step.stepNo && m.status !== "rejected" && m.status !== "failed")) continue;
    if (e.contact.unsubscribed || e.contact.emailStatus === "bounced" || e.contact.deletedAt) {
      await prisma.$transaction((tx) => stopEnrollmentTx(tx, e.id, e.contact.unsubscribed ? "unsubscribed" : "bounced", "Contact can't be emailed"));
      continue;
    }
    const prevSent = e.emails.find((m) => m.status === "sent" && (m.stepNo ?? 0) < step.stepNo);
    const prevMessage = prevSent?.messageId ? await prisma.message.findFirst({ where: { messageIdHeader: prevSent.messageId } }) : null;
    const firstStep = e.sequence.steps[0]!;
    const threaded = step.stepNo > 1 && step.threaded;
    // a threaded follow-up replies to what was actually sent (for follow-ups after an approved email, step 1 is that email)
    const threadSubject = (prevSent?.subject ?? firstStep.subject).replace(/^(re:\s*)+/i, "");
    const subject = threaded && !step.subject ? `Re: ${threadSubject}` : step.subject || `Re: ${threadSubject}`;
    const draft = await prisma.$transaction(async (tx) => {
      const d = await tx.emailDraft.create({
        data: {
          contactId: e.contactId,
          mailboxId: e.mailboxId ?? e.sequence.mailboxId,
          subject,
          bodyHtml: step.bodyTemplate,
          mode: step.mode,
          isCold: true,
          status: "pending_approval",
          authorType: "user",
          authorId: null,
          authorName: `Sequence “${e.sequence.name}” step ${step.stepNo}`,
          scheduledAt: e.nextSendAt,
          enrollmentId: e.id,
          stepNo: step.stepNo,
          inReplyToId: threaded ? (prevMessage?.id ?? null) : null,
        },
      });
      await tx.emailVersion.create({
        data: { draftId: d.id, version: 1, subject: d.subject, bodyHtml: d.bodyHtml, event: "created", actorType: "user", actorName: d.authorName },
      });
      await tx.approval.create({
        data: {
          requestedBy: "user",
          requesterName: d.authorName,
          action: "send_email",
          payload: { draftId: d.id, to: e.contact.email, subject, enrollmentId: e.id, stepNo: step.stepNo } as Prisma.InputJsonValue,
        },
      });
      await logActivity(tx, { ...systemActor, name: "Sequence runner" }, "generate_step", "email", d.id, null, { sequence: e.sequence.name, step: step.stepNo, due: e.nextSendAt });
      return d;
    });
    created.push(draft.id);
  }
  return { created: created.length, ids: created };
}
