import { prisma } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { notFound } from "../errors";
import { logActivity } from "../activity";
import { decrypt, encrypt } from "../crypto";
import { mailboxInput, mailboxUpdate } from "../validation";
import { AppError } from "../errors";
import { effectiveCap, usedOnDay } from "../email/slots";
import { busyTimes, mailboxRules, validateWindow } from "./scheduling";
import { verifySmtp } from "../email/mailer";
import { verifyImap } from "../email/imap";

const publicFields = {
  id: true, address: true, fromName: true, smtpHost: true, smtpPort: true, smtpSecure: true,
  imapHost: true, imapPort: true, username: true, signatureHtml: true, dailyCap: true,
  warmupDay: true, health: true, active: true, createdAt: true,
  warmupEnabled: true, warmupStartCap: true, warmupIncrement: true, warmupStartedAt: true,
  timezone: true, windowStart: true, windowEnd: true, sendDays: true, minGapMinutes: true, maxGapMinutes: true,
  paused: true, lastError: true, lastCheckedAt: true, imapSyncedAt: true,
} as const;

export async function listMailboxes(actor: Actor) {
  requireScope(actor, "read");
  return prisma.mailbox.findMany({ orderBy: { createdAt: "asc" }, select: publicFields });
}

export async function getMailbox(actor: Actor, id: string) {
  requireScope(actor, "read");
  const m = await prisma.mailbox.findUnique({ where: { id }, select: publicFields });
  if (!m) notFound("Mailbox");
  return m;
}

export async function createMailbox(actor: Actor, input: unknown) {
  requireAdmin(actor, "add mailboxes");
  const { password, ...data } = mailboxInput.parse(input);
  validateWindow(data.windowStart, data.windowEnd);
  if (data.maxGapMinutes < data.minGapMinutes) throw new AppError("bad_request", "Max gap must be at least the min gap");
  return prisma.$transaction(async (tx) => {
    const m = await tx.mailbox.create({ data: { ...data, warmupStartedAt: new Date(), passwordEnc: encrypt(password) }, select: publicFields });
    await logActivity(tx, actor, "create", "mailbox", m.id, null, m);
    return m;
  });
}

export async function updateMailbox(actor: Actor, id: string, input: unknown) {
  requireAdmin(actor, "edit mailboxes");
  const { password, ...data } = mailboxUpdate.parse(input);
  const before = await prisma.mailbox.findUnique({ where: { id }, select: publicFields });
  if (!before) notFound("Mailbox");
  validateWindow(data.windowStart ?? before.windowStart, data.windowEnd ?? before.windowEnd);
  if ((data.maxGapMinutes ?? before.maxGapMinutes) < (data.minGapMinutes ?? before.minGapMinutes)) throw new AppError("bad_request", "Max gap must be at least the min gap");
  return prisma.$transaction(async (tx) => {
    const m = await tx.mailbox.update({
      where: { id },
      data: { ...data, ...(password ? { passwordEnc: encrypt(password) } : {}) },
      select: publicFields,
    });
    await logActivity(tx, actor, "update", "mailbox", id, before, m);
    return m;
  });
}

/** For the mailer only. Never return this through the API. */
export async function mailboxCredentials(id: string) {
  const m = await prisma.mailbox.findUnique({ where: { id } });
  if (!m) notFound("Mailbox");
  return { ...m, password: decrypt(m.passwordEnc) };
}

/** Hard rule: a mailbox may never exceed its daily cap (after warm-up). Counts sent and queued emails for that day in the mailbox's zone. */
export async function mailboxUsage(mailboxId: string, day: Date) {
  const m = await prisma.mailbox.findUnique({ where: { id: mailboxId } });
  if (!m) notFound("Mailbox");
  const rules = mailboxRules(m);
  const busy = await busyTimes(prisma, mailboxId, day);
  const used = usedOnDay(rules, busy, day);
  const cap = effectiveCap(rules, day);
  return { used, cap, remaining: Math.max(0, cap - used) };
}

/** Log in over SMTP and IMAP and record the result on the mailbox. */
export async function testMailbox(actor: Actor, id: string) {
  requireAdmin(actor, "test mailboxes");
  const c = await mailboxCredentials(id);
  const result: { smtp: string; imap: string } = { smtp: "ok", imap: "ok" };
  try {
    await verifySmtp({ host: c.smtpHost, port: c.smtpPort, secure: c.smtpSecure, username: c.username, password: c.password });
  } catch (e) {
    result.smtp = e instanceof Error ? e.message : String(e);
  }
  try {
    await verifyImap({ host: c.imapHost, port: c.imapPort, username: c.username, password: c.password });
  } catch (e) {
    result.imap = e instanceof Error ? e.message : String(e);
  }
  const ok = result.smtp === "ok" && result.imap === "ok";
  await prisma.$transaction(async (tx) => {
    await tx.mailbox.update({
      where: { id },
      data: { health: ok ? "ok" : "error", lastCheckedAt: new Date(), lastError: ok ? null : `SMTP: ${result.smtp}; IMAP: ${result.imap}` },
    });
    await logActivity(tx, actor, "test", "mailbox", id, null, result);
  });
  return { ok, ...result };
}

/** Today's numbers for each mailbox, for the dashboard. */
export async function mailboxStats(actor: Actor) {
  requireScope(actor, "read");
  const list = await prisma.mailbox.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
  const now = new Date();
  return Promise.all(
    list.map(async (m) => {
      const u = await mailboxUsage(m.id, now);
      return { id: m.id, address: m.address, health: m.health, paused: m.paused, ...u };
    }),
  );
}
