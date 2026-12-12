/**
 * Pure scheduling logic: given a mailbox's rules, the recipient's business hours
 * and the times already taken on that mailbox, find when an email may go out.
 * No database access here, so it is easy to test.
 */
import { atLocalMinutes, hhmm, localDateKey, minutesOfDay, startOfLocalDay, zonedParts } from "./timezone";

export interface MailboxRules {
  timezone: string;
  windowStart: string;
  windowEnd: string;
  sendDays: number[];
  minGapMinutes: number;
  maxGapMinutes: number;
  dailyCap: number;
  warmupEnabled: boolean;
  warmupStartCap: number;
  warmupIncrement: number;
  warmupStartedAt: Date | null;
  createdAt: Date;
}

export interface RecipientRules {
  timezone: string;
  start: string;
  end: string;
  days: number[];
  /** false lets an email go outside the recipient's business hours (replies to people who wrote in). */
  enforce: boolean;
}

export interface SlotRequest {
  mailbox: MailboxRules;
  recipient: RecipientRules;
  /** not before this instant */
  earliest: Date;
  /** sends already sent or scheduled on this mailbox (excluding the email being placed) */
  busy: Date[];
  now?: Date;
  /** preferred minute of the day in the recipient's zone, e.g. 600 for 10:00 */
  preferredMinute?: number | null;
  /** exact mode: ignore the mailbox window and spacing, keep caps and recipient hours */
  exact?: boolean;
  /** 0..1, used to vary the gap between sends; pass a fixed value in tests */
  random?: () => number;
}

const MIN = 60_000;
const DAY = 86_400_000;

/** Today's cap for the mailbox, following the warm-up ramp. */
export function effectiveCap(m: MailboxRules, at: Date): number {
  if (!m.warmupEnabled) return m.dailyCap;
  const start = m.warmupStartedAt ?? m.createdAt;
  const days = Math.max(0, Math.floor((at.getTime() - start.getTime()) / DAY));
  return Math.max(1, Math.min(m.dailyCap, m.warmupStartCap + m.warmupIncrement * days));
}

export function usedOnDay(m: MailboxRules, busy: Date[], at: Date) {
  const key = localDateKey(at, m.timezone);
  return busy.filter((b) => localDateKey(b, m.timezone) === key).length;
}

function nextDayAt(t: Date, tz: string, minute: number) {
  return atLocalMinutes(startOfLocalDay(t, tz, 1), tz, minute);
}

/** Move t into the next open part of a daily window; returns null if t is already inside it. */
function fitWindow(t: Date, tz: string, startMin: number, endMin: number, days: number[]): Date | null {
  const wd = zonedParts(t, tz).weekday;
  if (!days.includes(wd)) return nextDayAt(t, tz, startMin);
  const mins = minutesOfDay(t, tz);
  if (mins < startMin) return atLocalMinutes(t, tz, startMin);
  if (mins >= endMin) return nextDayAt(t, tz, startMin);
  return null;
}

export interface SlotResult {
  at: Date;
  /** what pushed the time later, for showing the person why */
  notes: string[];
}

export function findSlot(req: SlotRequest): SlotResult {
  const now = req.now ?? new Date();
  const rnd = req.random ?? Math.random;
  const m = req.mailbox;
  const r = req.recipient;
  const mStart = hhmm(m.windowStart);
  const mEnd = hhmm(m.windowEnd);
  const rStart = hhmm(r.start);
  const rEnd = hhmm(r.end);
  if (!m.sendDays.length) throw new Error("This mailbox has no sending days set");
  if (r.enforce && !r.days.length) throw new Error("No recipient business days are set");

  const notes = new Set<string>();
  let t = new Date(Math.max(req.earliest.getTime(), now.getTime()));

  if (req.preferredMinute != null && !req.exact) {
    const mins = minutesOfDay(t, r.timezone);
    if (mins <= req.preferredMinute) t = atLocalMinutes(t, r.timezone, req.preferredMinute);
    else if (mins > req.preferredMinute + 90) t = nextDayAt(t, r.timezone, req.preferredMinute);
  }

  // When a window pushes the send to a later day, keep the preferred time of day
  // on that day. Give up on the preference after a few tries (it may never fit).
  let prefTries = req.preferredMinute != null && !req.exact ? 4 : 0;
  const keepPreferred = (moved: Date) => {
    if (prefTries > 0 && minutesOfDay(moved, r.timezone) < req.preferredMinute!) {
      prefTries--;
      return atLocalMinutes(moved, r.timezone, req.preferredMinute!);
    }
    return moved;
  };

  for (let i = 0; i < 1500; i++) {
    if (!req.exact) {
      const moved = fitWindow(t, m.timezone, mStart, mEnd, m.sendDays);
      if (moved) { t = keepPreferred(moved); notes.add("mailbox sending window"); continue; }
    }
    if (r.enforce) {
      const moved = fitWindow(t, r.timezone, rStart, rEnd, r.days);
      if (moved) { t = keepPreferred(moved); notes.add("recipient's business hours"); continue; }
    }
    if (usedOnDay(m, req.busy, t) >= effectiveCap(m, t)) {
      t = startOfLocalDay(t, m.timezone, 1);
      notes.add(m.warmupEnabled ? "daily cap (warm-up)" : "daily cap");
      continue;
    }
    if (!req.exact) {
      const gapMs = m.minGapMinutes * MIN;
      const clash = req.busy.find((b) => Math.abs(b.getTime() - t.getTime()) < gapMs);
      if (clash) {
        const span = Math.max(0, m.maxGapMinutes - m.minGapMinutes);
        t = new Date(clash.getTime() + (m.minGapMinutes + Math.round(rnd() * span)) * MIN);
        notes.add("spacing between sends");
        continue;
      }
    }
    return { at: t, notes: [...notes] };
  }
  throw new Error(
    `No time works: the mailbox sends ${m.windowStart}-${m.windowEnd} ${m.timezone}, which never overlaps ${r.start}-${r.end} in ${r.timezone}. Widen the mailbox's sending window.`,
  );
}

/** Reasons an exact time can't be used. Empty means it is fine. */
export function exactViolations(req: Omit<SlotRequest, "exact" | "preferredMinute"> & { at: Date }): string[] {
  const now = req.now ?? new Date();
  const out: string[] = [];
  if (req.at.getTime() < now.getTime() - 5 * MIN) out.push("That time is in the past");
  const r = req.recipient;
  if (r.enforce && fitWindow(req.at, r.timezone, hhmm(r.start), hhmm(r.end), r.days)) {
    out.push(`It's outside the recipient's business hours (${r.start}-${r.end} ${r.timezone})`);
  }
  if (usedOnDay(req.mailbox, req.busy, req.at) >= effectiveCap(req.mailbox, req.at)) {
    out.push(`The mailbox's cap for that day is already used (${effectiveCap(req.mailbox, req.at)} a day)`);
  }
  return out;
}
