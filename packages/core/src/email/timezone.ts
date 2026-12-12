/**
 * Small time-zone helpers built on Intl, so we need no date library.
 * Weekdays are ISO: 1 = Monday ... 7 = Sunday.
 */

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 1 = Mon .. 7 = Sun
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      weekday: "short", hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(date)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday] ?? 1,
  };
}

/** Milliseconds the zone is ahead of UTC at this instant. */
function offsetMs(date: Date, tz: string) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, date.getUTCSeconds(), date.getUTCMilliseconds());
  return asUtc - date.getTime();
}

/** The instant when the wall clock in `tz` reads the given local date and time. Handles DST. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - offsetMs(new Date(guess), tz);
  // second pass settles DST edges
  t = guess - offsetMs(new Date(t), tz);
  return new Date(t);
}

/** Parse "HH:MM" into minutes after midnight. */
export function hhmm(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`Invalid time "${s}", expected HH:MM`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) throw new Error(`Invalid time "${s}"`);
  return h * 60 + min;
}

/** Local calendar date in a zone, as YYYY-MM-DD. */
export function localDateKey(date: Date, tz: string) {
  const p = zonedParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Start (00:00) of the local day containing `date`, plus `addDays` days. */
export function startOfLocalDay(date: Date, tz: string, addDays = 0): Date {
  const p = zonedParts(date, tz);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + addDays));
  return zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, tz);
}

/** The instant of local time `minutes` after midnight on the local day containing `date`. */
export function atLocalMinutes(date: Date, tz: string, minutes: number): Date {
  const p = zonedParts(date, tz);
  return zonedTimeToUtc(p.year, p.month, p.day, Math.floor(minutes / 60), minutes % 60, tz);
}

export function minutesOfDay(date: Date, tz: string) {
  const p = zonedParts(date, tz);
  return p.hour * 60 + p.minute;
}

/** Best-guess business time zone from a country name or code, for contacts without one. */
const COUNTRY_TZ: Record<string, string> = {
  uk: "Europe/London", gb: "Europe/London", "united kingdom": "Europe/London", england: "Europe/London", scotland: "Europe/London", wales: "Europe/London",
  ie: "Europe/Dublin", ireland: "Europe/Dublin",
  us: "America/New_York", usa: "America/New_York", "united states": "America/New_York",
  ca: "America/Toronto", canada: "America/Toronto",
  au: "Australia/Sydney", australia: "Australia/Sydney",
  nz: "Pacific/Auckland", "new zealand": "Pacific/Auckland",
  de: "Europe/Berlin", germany: "Europe/Berlin", fr: "Europe/Paris", france: "Europe/Paris",
  nl: "Europe/Amsterdam", netherlands: "Europe/Amsterdam", es: "Europe/Madrid", spain: "Europe/Madrid",
  ae: "Asia/Dubai", uae: "Asia/Dubai", pk: "Asia/Karachi", pakistan: "Asia/Karachi", in: "Asia/Kolkata", india: "Asia/Kolkata",
  sg: "Asia/Singapore", singapore: "Asia/Singapore", za: "Africa/Johannesburg", "south africa": "Africa/Johannesburg",
};

export function countryTimeZone(country: string | null | undefined): string | null {
  if (!country) return null;
  return COUNTRY_TZ[country.trim().toLowerCase()] ?? null;
}

export function recipientTimeZone(
  contact: { timezone?: string | null; company?: { country?: string | null } | null },
  fallback: string,
): string {
  if (isValidTimeZone(contact.timezone)) return contact.timezone;
  return countryTimeZone(contact.company?.country) ?? fallback;
}

export function formatInZone(date: Date, tz: string) {
  return date.toLocaleString("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}
