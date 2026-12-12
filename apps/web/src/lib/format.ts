// Pure helpers with no "use client": safe to call from server components and client components alike.
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function fmtDate(d: string | Date | null | undefined, withTime = false) {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString("en-GB", withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
}

export function errMsg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export const STAGE_LABEL: Record<string, string> = {
  new: "New", researched: "Researched", contacted: "Contacted", replied: "Replied",
  meeting: "Meeting", proposal: "Proposal", won: "Won", lost: "Lost",
};

export function contactName(c: { firstName?: string | null; lastName?: string | null; email?: string | null }) {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "Unnamed";
}

export type LogRow = { id: string; actor: string; actorName: string; action: string; entity: string; entityId: string | null; createdAt: string | Date; after?: unknown };
export function describeLog(l: LogRow) {
  const a = l.after as Record<string, unknown> | null;
  if (l.action === "move_stage" && a?.stage) return `moved deal to ${STAGE_LABEL[String(a.stage)] ?? a.stage}`;
  if (l.entity === "note" && l.action === "create") return `added a note: “${String(a?.text ?? "").slice(0, 90)}”`;
  if (l.entity === "task" && l.action === "create") return `created task “${String(a?.text ?? "").slice(0, 80)}”`;
  if (l.entity === "email") return `${l.action.replaceAll("_", " ")} email${a?.subject ? ` “${a.subject}”` : ""}`;
  return `${l.action.replaceAll("_", " ")} ${l.entity.replaceAll("_", " ")}`;
}

export const DAYS = [
  { n: 1, short: "Mon" }, { n: 2, short: "Tue" }, { n: 3, short: "Wed" }, { n: 4, short: "Thu" },
  { n: 5, short: "Fri" }, { n: 6, short: "Sat" }, { n: 7, short: "Sun" },
];

/** Zones that cover the UK, US, Australia and New Zealand, plus a few common ones. */
export const TIMEZONES = [
  "Europe/London", "Europe/Dublin", "Europe/Berlin", "Europe/Paris", "Europe/Amsterdam",
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Toronto",
  "Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth",
  "Pacific/Auckland", "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Singapore", "UTC",
];

export function fmtInZone(d: string | Date | null | undefined, tz: string, withDay = true) {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString("en-GB", { timeZone: tz, ...(withDay ? { weekday: "short", day: "numeric", month: "short" } : {}), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export const CLASS_LABEL: Record<string, string> = {
  interested: "Interested", not_now: "Not now", not_interested: "Not interested", unsubscribe: "Unsubscribe", out_of_office: "Out of office", bounce: "Bounce", other: "Unclassified",
};
