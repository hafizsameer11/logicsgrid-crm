import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, systemActor } from "../actor";
import { logActivity } from "../activity";
import { randomToken } from "../crypto";
import { isHardBounce, sendViaSmtp } from "../email/mailer";
import { usedOnDay, effectiveCap } from "../email/slots";
import { renderEmail } from "../email/render";
import { getSettings } from "./settings";
import { mailboxCredentials } from "./mailboxes";
import { busyTimes, mailboxRules, planSend } from "./scheduling";
import { advanceEnrollment, stopContactEnrollments } from "./sequences";

const sender: Actor = { ...systemActor, name: "Sender" };
const MAX_ATTEMPTS = 3;
const LATE_MS = 30 * 60_000;

const include = {
  contact: { include: { company: true } },
  mailbox: true,
  inReplyTo: true,
} satisfies Prisma.EmailDraftInclude;
type Loaded = Prisma.EmailDraftGetPayload<{ include: typeof include }>;

export interface DispatchResult {
  id: string;
  outcome: "sent" | "rescheduled" | "retry" | "failed" | "skipped";
  detail?: string;
}

/**
 * Worker job: claim emails that are due and send them. Claiming uses
 * FOR UPDATE SKIP LOCKED, so two workers never send the same email.
 */
export async function dispatchDue(opts: { now?: Date; limit?: number } = {}): Promise<DispatchResult[]> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 20;
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE email_drafts SET status = 'sending', attempts = attempts + 1, updated_at = now()
    WHERE id IN (
      SELECT d.id FROM email_drafts d JOIN mailboxes m ON m.id = d.mailbox_id
      WHERE d.status = 'scheduled' AND d.deleted_at IS NULL AND d.scheduled_at <= ${now}
        AND m.paused = false AND m.active = true
      ORDER BY d.scheduled_at
      LIMIT ${limit}
      FOR UPDATE OF d SKIP LOCKED
    )
    RETURNING id`;
  const out: DispatchResult[] = [];
  for (const { id } of claimed) out.push(await sendOne(id, now));
  return out;
}

async function setBack(id: string, data: Prisma.EmailDraftUpdateInput, note: string, outcome: DispatchResult["outcome"]): Promise<DispatchResult> {
  await prisma.$transaction(async (tx) => {
    await tx.emailDraft.update({ where: { id }, data });
    await logActivity(tx, sender, outcome, "email", id, null, { note });
  });
  return { id, outcome, detail: note };
}

async function sendOne(id: string, now: Date): Promise<DispatchResult> {
  const d = await prisma.emailDraft.findUnique({ where: { id }, include });
  if (!d || !d.mailbox) return setBack(id, { status: "failed", lastError: "Missing mailbox" }, "Missing mailbox", "failed");
  const c = d.contact;

  // hard rules, checked again at the moment of sending
  const blocked = !c.email ? "Contact has no email" : c.deletedAt ? "Contact was deleted" : c.unsubscribed ? "Contact unsubscribed" : c.emailStatus === "bounced" ? "Contact's address bounced" : null;
  if (blocked) return setBack(id, { status: "failed", lastError: blocked, attempts: { decrement: 1 } }, blocked, "failed");

  // late (worker was down) or the day's cap is already used: put it on the next allowed slot
  const rules = mailboxRules(d.mailbox);
  const busy = (await busyTimes(prisma, d.mailbox.id, now, id)).filter((t) => t <= now);
  const capFull = usedOnDay(rules, busy, now) >= effectiveCap(rules, now);
  const late = d.scheduleMode === "slot" && d.scheduledAt && now.getTime() - d.scheduledAt.getTime() > LATE_MS;
  if (capFull || late) {
    const plan = await planSend(prisma, d, { mode: "slot", at: now.toISOString() });
    const why = capFull ? "Daily cap reached" : "Missed its slot";
    return setBack(id, { status: "scheduled", scheduledAt: plan.at, attempts: { decrement: 1 } }, `${why}; moved to ${plan.mailboxLocal}`, "rescheduled");
  }

  const settings = await getSettings();
  const rendered = renderEmail({
    subject: d.subject,
    bodyHtml: d.bodyHtml,
    mode: d.mode,
    isCold: d.isCold,
    contact: c,
    mailbox: d.mailbox,
    settings,
    inReplyTo: d.inReplyTo,
  });
  const domain = d.mailbox.address.split("@")[1] ?? "localhost";
  const messageId = `<${randomToken(12)}.${now.getTime()}@${domain}>`;

  try {
    const creds = await mailboxCredentials(d.mailbox.id);
    await sendViaSmtp(
      { host: creds.smtpHost, port: creds.smtpPort, secure: creds.smtpSecure, username: creds.username, password: creds.password },
      { from: { name: creds.fromName, address: creds.address }, to: c.email!, rendered, messageId },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isHardBounce(err)) {
      await prisma.$transaction(async (tx) => {
        await tx.emailDraft.update({ where: { id }, data: { status: "failed", lastError: `Bounced: ${msg}` } });
        await tx.contact.update({ where: { id: c.id }, data: { emailStatus: "bounced" } });
        await stopContactEnrollments(tx, c.id, "bounced", "Address bounced");
        await logActivity(tx, sender, "bounce", "contact", c.id, { emailStatus: c.emailStatus }, { emailStatus: "bounced", reason: msg });
      });
      return { id, outcome: "failed", detail: `Bounced: ${msg}` };
    }
    if (d.attempts < MAX_ATTEMPTS) {
      return setBack(id, { status: "scheduled", scheduledAt: new Date(now.getTime() + d.attempts * 10 * 60_000), lastError: msg }, `Retry ${d.attempts}/${MAX_ATTEMPTS}: ${msg}`, "retry");
    }
    await prisma.mailbox.update({ where: { id: d.mailbox.id }, data: { health: "error", lastError: msg } });
    return setBack(id, { status: "failed", lastError: msg }, `Gave up after ${MAX_ATTEMPTS} attempts: ${msg}`, "failed");
  }

  const sentAt = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.emailDraft.update({ where: { id }, data: { status: "sent", sentAt, messageId, lastError: null } });
    await tx.message.create({
      data: {
        contactId: c.id,
        mailboxId: d.mailbox!.id,
        direction: "outbound",
        subject: rendered.subject,
        bodyHtml: rendered.html,
        bodyText: rendered.text,
        messageIdHeader: messageId,
        inReplyTo: d.inReplyTo?.messageIdHeader ?? null,
        references: rendered.headers["References"] ?? null,
        threadId: d.inReplyTo?.threadId ?? d.inReplyTo?.messageIdHeader ?? messageId,
        fromAddress: d.mailbox!.address,
        toAddress: c.email,
        sentAt,
      },
    });
    await tx.mailbox.update({ where: { id: d.mailbox!.id }, data: { health: "ok", lastError: null } });
    if (c.companyId) {
      await tx.deal.updateMany({ where: { companyId: c.companyId, deletedAt: null, stage: { in: ["new", "researched"] } }, data: { stage: "contacted" } });
    }
    if (d.enrollmentId && d.stepNo) await advanceEnrollment(tx, d.enrollmentId, d.stepNo, sentAt);
    await logActivity(tx, sender, "send", "email", id, { status: "sending" }, { status: "sent", to: c.email, subject: rendered.subject, messageId });
  });
  return { id, outcome: "sent" };
}

/** Manually retry a failed email now (admin). */
export async function retryFailed(actor: Actor, id: string) {
  if (actor.role !== "admin" || actor.type !== "user") throw new Error("Only admins can retry");
  const d = await prisma.emailDraft.findUnique({ where: { id } });
  if (!d || d.status !== "failed") throw new Error("Only failed emails can be retried");
  return prisma.$transaction(async (tx) => {
    const after = await tx.emailDraft.update({ where: { id }, data: { status: "scheduled", scheduledAt: new Date(), attempts: 0, lastError: null, scheduleMode: "slot" } });
    await logActivity(tx, actor, "retry", "email", id, { status: "failed" }, { status: "scheduled" });
    return after;
  });
}
