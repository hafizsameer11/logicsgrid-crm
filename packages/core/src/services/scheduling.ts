import { applyMerge, mergeContext } from "../email/merge";
import type { Mailbox, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { effectiveCap, exactViolations, findSlot, type MailboxRules, type RecipientRules } from "../email/slots";
import { atLocalMinutes, formatInZone, hhmm, localDateKey, recipientTimeZone, startOfLocalDay, zonedParts, zonedTimeToUtc } from "../email/timezone";
import { getSettings, type Settings } from "./settings";

export const scheduleInput = z.object({
  /**
   * slot: the next allowed time not before `at` (or now); exact: precisely `at`;
   * now: straight away, ignoring business hours, the cap and spacing (for internal tests)
   */
  mode: z.enum(["slot", "exact", "now"]).default("slot"),
  /** an ISO instant, or a local "YYYY-MM-DDTHH:MM" read in `timezone` */
  at: z.string().optional().nullable(),
  /** which zone a local `at` is in: "recipient", "mailbox", or an IANA zone. Defaults to recipient. */
  timezone: z.string().optional().nullable(),
  comment: z.string().optional(),
  /**
   * one-click choices, worked out in the recipient's time zone:
   * next_weekday_morning: the next Mon-Fri at 09:00; tomorrow_morning: tomorrow at 09:00 (moved on by the rules if needed)
   */
  preset: z.enum(["next_weekday_morning", "tomorrow_morning"]).optional().nullable(),
  /** never send on a Saturday or Sunday, whatever the mailbox allows */
  weekdaysOnly: z.boolean().optional(),
});
export type ScheduleInput = z.input<typeof scheduleInput>;

export function mailboxRules(m: Mailbox): MailboxRules {
  return {
    timezone: m.timezone,
    windowStart: m.windowStart,
    windowEnd: m.windowEnd,
    sendDays: m.sendDays,
    minGapMinutes: m.minGapMinutes,
    maxGapMinutes: m.maxGapMinutes,
    dailyCap: m.dailyCap,
    warmupEnabled: m.warmupEnabled,
    warmupStartCap: m.warmupStartCap,
    warmupIncrement: m.warmupIncrement,
    warmupStartedAt: m.warmupStartedAt,
    createdAt: m.createdAt,
  };
}

export function parseDays(s: string): number[] {
  return s.split(",").map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= 7);
}

export function recipientRules(
  contact: { timezone?: string | null; company?: { country?: string | null } | null },
  settings: Settings,
  opts: { isReply?: boolean } = {},
): RecipientRules {
  return {
    timezone: recipientTimeZone(contact, settings.defaultTimezone),
    start: settings.recipientStart,
    end: settings.recipientEnd,
    days: parseDays(settings.recipientDays),
    // a reply to someone who wrote in may go straight away; cold email waits for business hours
    enforce: settings.enforceRecipientHours === "true" && !opts.isReply,
  };
}

/** Times already taken on a mailbox around `from`, so slots are spaced and capped. */
export async function busyTimes(db: Tx | typeof prisma, mailboxId: string, from: Date, excludeDraftId?: string) {
  const start = new Date(from.getTime() - 2 * 86_400_000);
  const end = new Date(from.getTime() + 60 * 86_400_000);
  const rows = await db.emailDraft.findMany({
    where: {
      mailboxId,
      deletedAt: null,
      id: excludeDraftId ? { not: excludeDraftId } : undefined,
      OR: [
        { status: { in: ["scheduled", "sending"] }, scheduledAt: { gte: start, lt: end } },
        { status: "sent", sentAt: { gte: start, lt: end } },
      ],
    },
    select: { status: true, scheduledAt: true, sentAt: true },
  });
  return rows.map((r) => (r.status === "sent" ? r.sentAt! : r.scheduledAt!));
}

/** Turn the person's input into an instant. Local times are read in the chosen zone. */
export function resolveAt(at: string | null | undefined, zone: string): Date | null {
  if (!at) return null;
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(at.trim());
  if (local) {
    const [, y, mo, d, h, mi] = local.map(Number) as unknown as number[];
    return zonedTimeToUtc(y!, mo!, d!, h!, mi!, zone);
  }
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) throw new AppError("bad_request", `Can't read the time "${at}"`);
  return t;
}

export interface Plan {
  at: Date;
  mode: "slot" | "exact" | "now";
  notes: string[];
  recipientTimezone: string;
  mailboxTimezone: string;
  recipientLocal: string;
  mailboxLocal: string;
  capForDay: number;
}

type DraftForPlan = {
  id: string;
  mailboxId: string | null;
  scheduledAt: Date | null;
  inReplyToId: string | null;
  isCold: boolean;
  stepNo?: number | null;
  contact: { timezone: string | null; company: { country: string | null } | null };
};

/** 09:00 (or the recipient window's start, if later) tomorrow, or on the next weekday, in the recipient's zone. */
export function presetTime(preset: "next_weekday_morning" | "tomorrow_morning", tz: string, windowStart = "09:00", now = new Date()): Date {
  const start = Math.max(hhmm("09:00"), hhmm(windowStart));
  for (let add = 1; add <= 7; add++) {
    const day = startOfLocalDay(now, tz, add);
    const noon = new Date(day.getTime() + 12 * 3600_000);
    if (preset === "next_weekday_morning" && zonedParts(noon, tz).weekday > 5) continue;
    return atLocalMinutes(noon, tz, start);
  }
  return atLocalMinutes(startOfLocalDay(now, tz, 1), tz, start);
}

/** Work out when a draft would go out. Throws with the reason and a suggestion if an exact time breaks a rule. */
export async function planSend(
  db: Tx | typeof prisma,
  d: DraftForPlan,
  input: ScheduleInput,
  opts: { preferredMinute?: number | null; /** times taken by emails planned in the same dry run, not yet saved */ extraBusy?: Date[] } = {},
): Promise<Plan> {
  const { mode: askedMode, at, timezone, preset, weekdaysOnly } = scheduleInput.parse(input);
  const mode = preset ? "slot" : askedMode;
  if (!d.mailboxId) throw new AppError("rule_violation", "Pick a sending mailbox first");
  const mailbox = await db.mailbox.findUnique({ where: { id: d.mailboxId } });
  if (!mailbox) notFound("Mailbox");
  if (!mailbox.active) throw new AppError("rule_violation", `Mailbox ${mailbox.address} is switched off`);
  const settings = await getSettings();
  const isReply = Boolean(d.inReplyToId) && !d.isCold;
  const rr = recipientRules(d.contact, settings, { isReply });
  const mr = mailboxRules(mailbox);
  if (weekdaysOnly) {
    mr.sendDays = mr.sendDays.filter((x) => x <= 5);
    rr.days = rr.days.filter((x) => x <= 5);
    if (!mr.sendDays.length) throw new AppError("rule_violation", `Mailbox ${mailbox.address} has no weekday sending days`);
  }
  const zone = !timezone || timezone === "recipient" ? rr.timezone : timezone === "mailbox" ? mr.timezone : timezone;
  const wanted = preset ? presetTime(preset, rr.timezone, rr.start) : resolveAt(at, zone);
  const busy = [...(await busyTimes(db, mailbox.id, wanted ?? new Date(), d.id)), ...(opts.extraBusy ?? [])];

  let result: { at: Date; notes: string[] };
  if (mode === "now") {
    result = { at: new Date(), notes: ["Sends straight away: business hours, the daily cap and spacing are ignored."] };
  } else if (mode === "exact") {
    if (!wanted) throw new AppError("bad_request", "Pick a date and time for an exact send");
    const v = exactViolations({ mailbox: mr, recipient: rr, earliest: wanted, busy, at: wanted });
    if (v.length) {
      const suggestion = findSlot({ mailbox: mr, recipient: rr, earliest: wanted, busy });
      throw new AppError("rule_violation", `${v.join(". ")}. The next allowed time is ${formatInZone(suggestion.at, rr.timezone)} (${rr.timezone}).`, {
        violations: v,
        suggestion: suggestion.at.toISOString(),
      });
    }
    result = { at: wanted, notes: [] };
  } else {
    const earliest = wanted ?? (d.scheduledAt && d.scheduledAt > new Date() ? d.scheduledAt : new Date());
    result = findSlot({ mailbox: mr, recipient: rr, earliest, busy, preferredMinute: opts.preferredMinute ?? null });
  }
  return {
    at: result.at,
    mode,
    notes: result.notes,
    recipientTimezone: rr.timezone,
    mailboxTimezone: mr.timezone,
    recipientLocal: formatInZone(result.at, rr.timezone),
    mailboxLocal: formatInZone(result.at, mr.timezone),
    capForDay: effectiveCap(mr, result.at),
  };
}

/** Serialise slot-picking per mailbox so two approvals can't take the same minute. */
export async function lockMailbox(tx: Tx, mailboxId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"mailbox:" + mailboxId}))`;
}

const planInclude = { contact: { include: { company: true } } } satisfies Prisma.EmailDraftInclude;

export async function previewSchedule(actor: Actor, draftId: string, input: ScheduleInput) {
  requireScope(actor, "read");
  const d = await prisma.emailDraft.findFirst({ where: { id: draftId, deletedAt: null }, include: planInclude });
  if (!d) notFound("Email");
  return planSend(prisma, d, input);
}

/** Admin moves a scheduled email to a new time (same rules as approving). */
export async function rescheduleDraft(actor: Actor, draftId: string, input: ScheduleInput) {
  requireAdmin(actor, "reschedule emails");
  const d = await prisma.emailDraft.findFirst({ where: { id: draftId, deletedAt: null }, include: planInclude });
  if (!d) notFound("Email");
  if (!["scheduled", "approved", "failed"].includes(d.status)) throw new AppError("rule_violation", `A ${d.status.replace("_", " ")} email can't be rescheduled`);
  return prisma.$transaction(async (tx) => {
    await lockMailbox(tx, d.mailboxId!);
    const plan = await planSend(tx, d, input);
    const after = await tx.emailDraft.update({
      where: { id: draftId },
      data: { status: "scheduled", scheduledAt: plan.at, scheduleMode: plan.mode, lastError: null },
    });
    await logActivity(tx, actor, "reschedule", "email", draftId, { scheduledAt: d.scheduledAt, status: d.status }, { scheduledAt: plan.at, mode: plan.mode });
    return { draft: after, plan };
  });
}

/** Admin takes a scheduled email off the schedule; it goes back to draft and needs approval again. */
export async function unscheduleDraft(actor: Actor, draftId: string) {
  requireAdmin(actor, "unschedule emails");
  const d = await prisma.emailDraft.findFirst({ where: { id: draftId, deletedAt: null } });
  if (!d) notFound("Email");
  if (!["scheduled", "approved", "failed"].includes(d.status)) throw new AppError("rule_violation", `A ${d.status} email can't be unscheduled`);
  return prisma.$transaction(async (tx) => {
    const after = await tx.emailDraft.update({ where: { id: draftId }, data: { status: "draft", scheduledAt: null, approvedAt: null, approvedById: null } });
    await logActivity(tx, actor, "unschedule", "email", draftId, { status: d.status, scheduledAt: d.scheduledAt }, { status: "draft" });
    return after;
  });
}

/** Day-by-day view of what's queued on each mailbox, with caps. */
export async function scheduleOverview(actor: Actor, opts: { days?: number } = {}) {
  requireScope(actor, "read");
  const days = Math.min(Math.max(opts.days ?? 14, 1), 60);
  const settings = await getSettings();
  const mailboxes = await prisma.mailbox.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
  const now = new Date();
  const until = new Date(now.getTime() + days * 86_400_000);
  const emails = await prisma.emailDraft.findMany({
    where: {
      deletedAt: null,
      OR: [
        { status: { in: ["scheduled", "sending"] }, scheduledAt: { lt: until } },
        { status: "failed" },
        { status: "sent", sentAt: { gte: startOfLocalDay(now, settings.defaultTimezone) } },
      ],
    },
    orderBy: [{ scheduledAt: "asc" }],
    include: { contact: { include: { company: true } }, mailbox: { select: { id: true, address: true, timezone: true } } },
  });
  const viewTz = settings.defaultTimezone;
  const dayKeys = Array.from({ length: days }, (_, i) => localDateKey(startOfLocalDay(now, viewTz, i), viewTz));
  const usage = mailboxes.map((m) => {
    const rules = mailboxRules(m);
    return {
      mailboxId: m.id,
      address: m.address,
      paused: m.paused,
      timezone: m.timezone,
      window: `${m.windowStart}-${m.windowEnd}`,
      days: dayKeys.map((key, i) => {
        const dayStart = startOfLocalDay(now, m.timezone, i);
        const k = localDateKey(dayStart, m.timezone);
        const used = emails.filter((e) => e.mailboxId === m.id && e.status !== "failed" && localDateKey((e.sentAt ?? e.scheduledAt)!, m.timezone) === k).length;
        return { date: key, used, cap: effectiveCap(rules, new Date(dayStart.getTime() + 12 * 3600_000)) };
      }),
    };
  });
  return {
    timezone: viewTz,
    days: dayKeys,
    mailboxes: usage,
    emails: emails.map((e) => {
      const rtz = recipientTimeZone(e.contact, settings.defaultTimezone);
      const when = e.sentAt ?? e.scheduledAt;
      return {
        id: e.id,
        subject: applyMerge(e.subject, mergeContext(e.contact)).output,
        status: e.status,
        scheduleMode: e.scheduleMode,
        at: when,
        dayKey: when ? localDateKey(when, viewTz) : null,
        recipientTimezone: rtz,
        recipientLocal: when ? formatInZone(when, rtz) : null,
        contactId: e.contactId,
        contactName: [e.contact.firstName, e.contact.lastName].filter(Boolean).join(" ") || e.contact.email,
        company: e.contact.company?.name ?? null,
        mailbox: e.mailbox?.address ?? null,
        stepNo: e.stepNo,
        lastError: e.lastError,
        attempts: e.attempts,
      };
    }),
  };
}

export function validateWindow(start: string, end: string) {
  if (hhmm(start) >= hhmm(end)) throw new AppError("bad_request", "The window must end after it starts");
}
