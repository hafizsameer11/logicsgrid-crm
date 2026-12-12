import { describe, expect, it } from "vitest";
import { exactViolations, findSlot, effectiveCap, type MailboxRules, type RecipientRules } from "../src/email/slots";
import { zonedTimeToUtc, zonedParts, recipientTimeZone, localDateKey } from "../src/email/timezone";
import { classify, stripQuoted } from "../src/services/inbox";

const mb = (over: Partial<MailboxRules> = {}): MailboxRules => ({
  timezone: "Europe/London", windowStart: "08:00", windowEnd: "18:00", sendDays: [1, 2, 3, 4, 5],
  minGapMinutes: 5, maxGapMinutes: 5, dailyCap: 30, warmupEnabled: false, warmupStartCap: 5, warmupIncrement: 2,
  warmupStartedAt: null, createdAt: new Date("2030-01-01T00:00:00Z"), ...over,
});
const rcpt = (tz: string, over: Partial<RecipientRules> = {}): RecipientRules => ({ timezone: tz, start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], enforce: true, ...over });
const now = new Date("2030-01-14T00:00:00Z"); // Monday

describe("time zones", () => {
  it("converts local wall time to UTC across DST", () => {
    expect(zonedTimeToUtc(2030, 1, 15, 9, 0, "Europe/London").toISOString()).toBe("2030-01-15T09:00:00.000Z");
    expect(zonedTimeToUtc(2030, 7, 15, 9, 0, "Europe/London").toISOString()).toBe("2030-07-15T08:00:00.000Z");
    expect(zonedTimeToUtc(2030, 1, 15, 9, 0, "Australia/Sydney").toISOString()).toBe("2030-01-14T22:00:00.000Z");
    expect(zonedParts(new Date("2030-01-14T22:00:00Z"), "Australia/Sydney")).toMatchObject({ day: 15, hour: 9, weekday: 2 });
  });
  it("guesses a zone from the company's country", () => {
    expect(recipientTimeZone({ company: { country: "NZ" } }, "Europe/London")).toBe("Pacific/Auckland");
    expect(recipientTimeZone({ timezone: "America/Chicago", company: { country: "US" } }, "Europe/London")).toBe("America/Chicago");
    expect(recipientTimeZone({ timezone: "Not/AZone" }, "Europe/London")).toBe("Europe/London");
  });
});

describe("slot finder", () => {
  it("lands inside the recipient's business hours in their own zone", () => {
    // London mailbox 08-18, recipient in New York 09-17: earliest overlap is 14:00 London (09:00 NY)
    const s = findSlot({ mailbox: mb(), recipient: rcpt("America/New_York"), earliest: new Date("2030-01-15T08:00:00Z"), busy: [], now });
    expect(s.at.toISOString()).toBe("2030-01-15T14:00:00.000Z");
    expect(s.notes).toContain("recipient's business hours");
  });
  it("skips weekends and non-sending days", () => {
    const s = findSlot({ mailbox: mb(), recipient: rcpt("Europe/London"), earliest: new Date("2030-01-19T10:00:00Z"), busy: [], now }); // Saturday
    expect(s.at.toISOString()).toBe("2030-01-21T09:00:00.000Z");
  });
  it("a recipient in Sydney gets it in their Monday morning, which is Sunday night in London", () => {
    const s = findSlot({ mailbox: mb({ sendDays: [1, 2, 3, 4, 5, 6, 7], windowStart: "00:00", windowEnd: "23:59" }), recipient: rcpt("Australia/Sydney"), earliest: new Date("2030-01-19T12:00:00Z"), busy: [], now });
    expect(zonedParts(s.at, "Australia/Sydney")).toMatchObject({ weekday: 1, hour: 9 });
  });
  it("spaces sends by the gap and rolls to the next day when the cap is full", () => {
    const base = new Date("2030-01-15T09:00:00Z");
    const s = findSlot({ mailbox: mb(), recipient: rcpt("Europe/London"), earliest: base, busy: [base], now, random: () => 0 });
    expect(s.at.toISOString()).toBe("2030-01-15T09:05:00.000Z");
    const full = findSlot({ mailbox: mb({ dailyCap: 2 }), recipient: rcpt("Europe/London"), earliest: base, busy: [base, new Date("2030-01-15T11:00:00Z")], now });
    expect(localDateKey(full.at, "Europe/London")).toBe("2030-01-16");
  });
  it("ramps the cap during warm-up", () => {
    const m = mb({ warmupEnabled: true, warmupStartCap: 5, warmupIncrement: 2, dailyCap: 30, warmupStartedAt: new Date("2030-01-01T00:00:00Z") });
    expect(effectiveCap(m, new Date("2030-01-01T12:00:00Z"))).toBe(5);
    expect(effectiveCap(m, new Date("2030-01-06T12:00:00Z"))).toBe(15);
    expect(effectiveCap(m, new Date("2030-03-01T12:00:00Z"))).toBe(30);
  });
  it("honours a preferred send time in the recipient's zone", () => {
    const s = findSlot({ mailbox: mb(), recipient: rcpt("Europe/London"), earliest: new Date("2030-01-15T08:00:00Z"), busy: [], now, preferredMinute: 10 * 60 + 30 });
    expect(s.at.toISOString()).toBe("2030-01-15T10:30:00.000Z");
  });
  it("replies may go outside business hours", () => {
    const s = findSlot({ mailbox: mb({ sendDays: [1, 2, 3, 4, 5, 6, 7], windowStart: "00:00", windowEnd: "23:59" }), recipient: rcpt("Europe/London", { enforce: false }), earliest: new Date("2030-01-15T21:00:00Z"), busy: [], now });
    expect(s.at.toISOString()).toBe("2030-01-15T21:00:00.000Z");
  });
  it("explains why an exact time is refused", () => {
    const v = exactViolations({ mailbox: mb(), recipient: rcpt("Europe/London"), earliest: now, busy: [], now, at: new Date("2030-01-15T20:00:00Z") });
    expect(v.join(" ")).toMatch(/business hours/);
    expect(exactViolations({ mailbox: mb(), recipient: rcpt("Europe/London"), earliest: now, busy: [], now, at: new Date("2030-01-15T10:00:00Z") })).toEqual([]);
  });
});

describe("reply classification", () => {
  const c = (text: string, subject = "Re: Dev capacity", from = "amelia@x.example") => classify({ from, subject, text, autoSubmitted: null });
  it("tags common replies", () => {
    expect(c("Sounds good, can we book a call next week?")).toBe("interested");
    expect(c("Not right now, maybe next quarter.")).toBe("not_now");
    expect(c("Please remove me from your list.")).toBe("unsubscribe");
    expect(c("No thanks, we do it in-house.")).toBe("not_interested");
    expect(c("I'm out of the office until Monday.", "Automatic reply: Dev capacity")).toBe("out_of_office");
    expect(c("Delivery failed", "Undeliverable: Dev capacity", "mailer-daemon@x.example")).toBe("bounce");
  });
  it("ignores the quoted thread", () => {
    expect(stripQuoted("Yes please\n\nOn Tue, Amelia wrote:\n> not interested")).toBe("Yes please");
    expect(c("Yes, send them over\n\nOn Tue, Hafiz wrote:\n> remove me")).toBe("interested");
  });
});

describe("preferred time across a weekend", () => {
  it("keeps the step's send time when business days push it to Monday", async () => {
    const { findSlot } = await import("../src/email/slots");
    const r = findSlot({
      mailbox: { timezone: "Europe/London", windowStart: "00:00", windowEnd: "23:59", sendDays: [1, 2, 3, 4, 5, 6, 7], dailyCap: 30, warmupEnabled: false, warmupStartCap: 5, warmupIncrement: 2, warmupStartedAt: null, createdAt: new Date("2026-01-01T00:00:00Z"), minGapMinutes: 0, maxGapMinutes: 0 },
      recipient: { timezone: "Europe/London", start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], enforce: true },
      earliest: new Date("2026-12-12T16:00:00Z"), // Saturday afternoon
      now: new Date("2026-12-12T16:00:00Z"),
      busy: [],
      preferredMinute: 9 * 60 + 30,
    });
    expect(r.at.toISOString()).toBe("2026-12-14T09:30:00.000Z");
  });
});
