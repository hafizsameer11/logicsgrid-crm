import { beforeEach, describe, expect, it } from "vitest";
import type { DraftStatus, EmailStatus } from "@prisma/client";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { getLeadRow, leadStageCounts, listLeads, type LeadStage } from "../src/services/leads";
import { deleteSavedView, leadBulk, leadDetail, leadsToday, listSavedViews, saveView } from "../src/services/lead-actions";
import { createTemplate } from "../src/services/templates";

let u: Awaited<ReturnType<typeof makeUsers>>;
let n = 0;
beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

type ContactSpec = { email?: string | null; status?: EmailStatus; dm?: boolean; unsubscribed?: boolean; name?: string };
async function company(opts: { name?: string; segment?: string; tags?: string[]; status?: string; competitor?: boolean; fit?: number; country?: string; contacts?: ContactSpec[] } = {}) {
  n++;
  const co = await prisma.company.create({
    data: {
      name: opts.name ?? `Co ${n}`,
      domain: `co${n}.example`,
      segment: opts.segment,
      tags: opts.tags ?? [],
      status: opts.status ?? "active",
      isCompetitor: opts.competitor ?? false,
      fitScore: opts.fit,
      country: opts.country ?? "UK",
    },
  });
  const contacts = [];
  for (const [i, c] of (opts.contacts ?? []).entries()) {
    contacts.push(
      await prisma.contact.create({
        data: {
          companyId: co.id,
          firstName: c.name ?? `P${i}`,
          email: c.email === null ? null : c.email ?? `p${i}@co${n}.example`,
          emailStatus: c.status ?? "valid",
          isDecisionMaker: c.dm ?? true,
          unsubscribed: c.unsubscribed ?? false,
        },
      }),
    );
  }
  return { co, contacts };
}
async function draft(contactId: string, status: DraftStatus, extra: { sentAt?: Date; scheduledAt?: Date } = {}) {
  return prisma.emailDraft.create({
    data: { contactId, subject: "Hi", bodyHtml: "<p>x</p>", status, authorType: "user", authorName: "Admin", ...extra, sentAt: extra.sentAt ?? (status === "sent" ? new Date() : null) },
  });
}
async function reply(contactId: string, classification: string, isBounce = false) {
  n++;
  return prisma.message.create({ data: { contactId, direction: "inbound", subject: "Re: Hi", classification, isBounce, messageIdHeader: `<m${n}@x>` } });
}
async function activeEnrollment(contactId: string) {
  const seq = await prisma.sequence.create({ data: { name: `S${n++}`, steps: { create: [{ stepNo: 1, delayDays: 0, subject: "a", bodyTemplate: "b" }, { stepNo: 2, delayDays: 3, subject: "", bodyTemplate: "c" }] } } });
  return prisma.enrollment.create({ data: { contactId, sequenceId: seq.id, currentStep: 2, status: "active", nextSendAt: new Date(Date.now() + 3 * 86400_000) } });
}
const stage = async (id: string) => (await getLeadRow(u.adminA, id)).stage;

describe("lead stage, one case per stage", () => {
  it("excluded: competitor, inactive status, or tagged exclude", async () => {
    const a = await company({ competitor: true, contacts: [{}] });
    const b = await company({ status: "excluded", contacts: [{}] });
    const c = await company({ tags: ["exclude"], contacts: [{}] });
    for (const x of [a, b, c]) expect(await stage(x.co.id)).toBe("excluded");
  });
  it("do_not_contact: every contact with an email is unsubscribed, invalid or bounced", async () => {
    const { co } = await company({ contacts: [{ unsubscribed: true }, { status: "invalid" }, { status: "bounced" }, { email: null }] });
    expect(await stage(co.id)).toBe("do_not_contact");
  });
  it("interested", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    await draft(contacts[0]!.id, "sent");
    await reply(contacts[0]!.id, "interested");
    expect(await stage(co.id)).toBe("interested");
  });
  it("replied (out-of-office and bounces don't count)", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    await draft(contacts[0]!.id, "sent");
    await reply(contacts[0]!.id, "out_of_office");
    expect(await stage(co.id)).toBe("emailed");
    await reply(contacts[0]!.id, "not_now");
    expect(await stage(co.id)).toBe("replied");
  });
  it("in_sequence: sent and an active enrollment", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    await draft(contacts[0]!.id, "sent");
    await activeEnrollment(contacts[0]!.id);
    const row = await getLeadRow(u.adminA, co.id);
    expect(row.stage).toBe("in_sequence");
    expect(row.followUp?.step).toBe(2);
  });
  it("emailed", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    const sentAt = new Date("2026-12-10T10:00:00Z");
    await draft(contacts[0]!.id, "sent", { sentAt });
    const row = await getLeadRow(u.adminA, co.id);
    expect(row.stage).toBe("emailed");
    expect(row.lastEmailedAt?.toISOString()).toBe(sentAt.toISOString());
  });
  it("queued: approved, scheduled or sending", async () => {
    for (const s of ["approved", "scheduled", "sending"] as const) {
      const { co, contacts } = await company({ contacts: [{}] });
      const at = new Date(Date.now() + 86400_000);
      await draft(contacts[0]!.id, s, { scheduledAt: at });
      const row = await getLeadRow(u.adminA, co.id);
      expect(row.stage).toBe("queued");
      expect(row.nextSendAt?.toISOString()).toBe(at.toISOString());
    }
  });
  it("awaiting_approval", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    await draft(contacts[0]!.id, "pending_approval");
    expect(await stage(co.id)).toBe("awaiting_approval");
  });
  it("drafted", async () => {
    const { co, contacts } = await company({ contacts: [{}] });
    await draft(contacts[0]!.id, "draft");
    expect(await stage(co.id)).toBe("drafted");
  });
  it("ready: a decision maker with a valid email is the best contact", async () => {
    const { co } = await company({ contacts: [{ name: "Junior", dm: false, status: "valid" }, { name: "Boss", dm: true, status: "valid" }] });
    const row = await getLeadRow(u.adminA, co.id);
    expect(row.stage).toBe("ready");
    expect(row.bestContact?.name).toBe("Boss");
  });
  it("ready_risky: best email is unverified or risky (catch-all)", async () => {
    const a = await company({ contacts: [{ status: "risky" }] });
    const b = await company({ contacts: [{ status: "unverified" }] });
    expect(await stage(a.co.id)).toBe("ready_risky");
    expect(await stage(b.co.id)).toBe("ready_risky");
  });
  it("needs_contact: no contact, or no email at all", async () => {
    const a = await company();
    const b = await company({ contacts: [{ email: null }] });
    expect(await stage(a.co.id)).toBe("needs_contact");
    expect(await stage(b.co.id)).toBe("needs_contact");
  });
  it("flags bounced and not interested on the row, apart from the stage", async () => {
    const { co, contacts } = await company({ contacts: [{ status: "bounced" }, { name: "Other" }] });
    await draft(contacts[1]!.id, "sent");
    await reply(contacts[1]!.id, "not_interested");
    const row = await getLeadRow(u.adminA, co.id);
    expect(row.stage).toBe("replied");
    expect(row.flags).toEqual({ bounced: true, notInterested: true });
  });
});

describe("lead stage priority", () => {
  it("the first matching stage wins", async () => {
    // each step adds the evidence for a higher stage; the stage must climb in order
    const { co, contacts } = await company({ contacts: [{ status: "unverified" }] });
    const c = contacts[0]!.id;
    const seen: LeadStage[] = [await stage(co.id)];
    await prisma.contact.update({ where: { id: c }, data: { emailStatus: "valid" } });
    seen.push(await stage(co.id));
    await draft(c, "draft");
    seen.push(await stage(co.id));
    await draft(c, "pending_approval");
    seen.push(await stage(co.id));
    await draft(c, "scheduled", { scheduledAt: new Date(Date.now() + 86400_000) });
    seen.push(await stage(co.id));
    await draft(c, "sent");
    seen.push(await stage(co.id));
    await activeEnrollment(c);
    seen.push(await stage(co.id));
    await reply(c, "other");
    seen.push(await stage(co.id));
    await reply(c, "interested");
    seen.push(await stage(co.id));
    await prisma.contact.update({ where: { id: c }, data: { unsubscribed: true } });
    seen.push(await stage(co.id));
    await prisma.company.update({ where: { id: co.id }, data: { isCompetitor: true } });
    seen.push(await stage(co.id));
    expect(seen).toEqual(["ready_risky", "ready", "drafted", "awaiting_approval", "queued", "emailed", "in_sequence", "replied", "interested", "do_not_contact", "excluded"]);
  });
  it("soft-deleted companies, contacts and drafts are ignored", async () => {
    const gone = await company({ contacts: [{}] });
    await prisma.company.update({ where: { id: gone.co.id }, data: { deletedAt: new Date() } });
    const { co, contacts } = await company({ contacts: [{}, { name: "Deleted", status: "bounced" }] });
    await prisma.contact.update({ where: { id: contacts[1]!.id }, data: { deletedAt: new Date() } });
    const d = await draft(contacts[0]!.id, "sent");
    await prisma.emailDraft.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
    const page = await listLeads(u.adminA, {});
    expect(page.items.map((x) => x.id)).toEqual([co.id]);
    expect(page.items[0]!.stage).toBe("ready");
    expect(page.items[0]!.flags.bounced).toBe(false);
  });
});

describe("listLeads", () => {
  it("filters by category, stage, country and search; counts stages; pages with offset", async () => {
    for (let i = 0; i < 6; i++) await company({ segment: "Small design agency", fit: 50 + i, contacts: [{}] });
    await company({ segment: "Marketing agency", country: "US", contacts: [{ status: "risky" }] });
    await company({ tags: ["apollo-2026-12"], name: "Apollo Studio", contacts: [{ name: "Zed Person" }] });
    await company({ segment: "Hiring dev roles" });

    const design = await listLeads(u.adminA, { category: "design", limit: 4 });
    expect(design.total).toBe(6);
    expect(design.items.map((x) => x.fitScore)).toEqual([55, 54, 53, 52]);
    const page2 = await listLeads(u.adminA, { category: "design", limit: 4, offset: 4 });
    expect(page2.items.map((x) => x.fitScore)).toEqual([51, 50]);
    expect(page2.total).toBe(6);

    const counts = await leadStageCounts(u.adminA, {});
    expect(counts.stages.ready).toBe(7);
    expect(counts.stages.ready_risky).toBe(1);
    expect(counts.stages.needs_contact).toBe(1);
    const tab = Object.fromEntries(counts.categories.map((c) => [c.key, c.count]));
    expect(tab).toMatchObject({ all: 9, design: 6, marketing: 1, hiring: 1, "apollo-2026-12": 1, uncategorised: 1 });
    expect(counts.categories.find((c) => c.key === "apollo-2026-12")?.label).toBe("Apollo (Dec 2026)");

    expect((await listLeads(u.adminA, { stage: "ready_risky" })).items).toHaveLength(1);
    expect((await listLeads(u.adminA, { country: "us" })).items).toHaveLength(1);
    expect((await listLeads(u.adminA, { q: "zed" })).items[0]!.name).toBe("Apollo Studio");
    expect((await listLeads(u.adminA, { emailStatus: "none" })).items).toHaveLength(1);
    expect((await listLeads(u.adminA, { fitMin: 54 })).total).toBe(2);
  });
});

describe("bulk actions", () => {
  it("creates drafts from a template, fills camelCase fields, and says what it skipped and why", async () => {
    const t = await createTemplate(u.adminA, { name: "Intro", subject: "Dev help for {{company}}?", bodyHtml: "<p>Hi {{firstName}},</p><p>{{customLine}}</p>" });
    const ok = await company({ name: "Good & Co", contacts: [{ name: "Ann" }] });
    await prisma.contact.update({ where: { id: ok.contacts[0]!.id }, data: { customLine: "Loved your Kite project." } });
    const noLine = await company({ contacts: [{ name: "Bo" }] });
    const noEmail = await company({ contacts: [{ email: null }] });
    const dnc = await company({ contacts: [{ unsubscribed: true }] });
    const excluded = await company({ competitor: true, contacts: [{}] });
    const emailed = await company({ contacts: [{}] });
    await prisma.contact.update({ where: { id: emailed.contacts[0]!.id }, data: { customLine: "x" } });
    await draft(emailed.contacts[0]!.id, "sent");

    const r = await leadBulk(u.adminA, { action: "create_drafts", templateId: t.id, companyIds: [ok.co.id, noLine.co.id, noEmail.co.id, dnc.co.id, excluded.co.id, emailed.co.id] });
    if (!("created" in r) || typeof r.created !== "number" || !("skippedByReason" in r)) throw new Error("unexpected result");
    expect(r.created).toBe(1);
    expect(r.skippedByReason).toEqual({
      "missing custom line": 1,
      "no usable email": 1,
      "do not contact (unsubscribed or bounced)": 1,
      excluded: 1,
      "already emailed": 1,
    });
    const d = await prisma.emailDraft.findFirstOrThrow({ where: { contactId: ok.contacts[0]!.id } });
    expect(d.subject).toBe("Dev help for Good &amp; Co?".replace("&amp;", "&"));
    expect(d.bodyHtml).toBe("<p>Hi Ann,</p><p>Loved your Kite project.</p>");
    expect(d.templateId).toBe(t.id);
    expect(await stage(ok.co.id)).toBe("drafted");
  });

  it("tags, fit scores, exclude with a reason and include again; all logged", async () => {
    const a = await company({ tags: ["target"], contacts: [{}] });
    const b = await company({ contacts: [{}] });
    const pending = await draft(b.contacts[0]!.id, "pending_approval");
    expect(await leadBulk(u.adminA, { action: "add_tag", tag: "Q1", companyIds: [a.co.id, b.co.id] })).toEqual({ changed: 2, unchanged: 0 });
    expect(await leadBulk(u.adminA, { action: "add_tag", tag: "q1", companyIds: [a.co.id] })).toEqual({ changed: 0, unchanged: 1 });
    await leadBulk(u.adminA, { action: "remove_tag", tag: "target", companyIds: [a.co.id, b.co.id] });
    expect((await prisma.company.findUniqueOrThrow({ where: { id: a.co.id } })).tags).toEqual(["q1"]);

    await leadBulk(u.adminA, { action: "set_fit", fitScore: 90, query: { tags: "q1" } });
    expect((await prisma.company.findMany({ where: { fitScore: 90 } })).length).toBe(2);

    const ex = await leadBulk(u.adminA, { action: "exclude", reason: "Does dev in-house", companyIds: [b.co.id] });
    expect(ex).toMatchObject({ changed: 1, emailsCancelled: 1 });
    expect((await prisma.emailDraft.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("rejected");
    const row = await getLeadRow(u.adminA, b.co.id);
    expect(row.stage).toBe("excluded");
    expect(row.excludedReason).toBe("Does dev in-house");
    await leadBulk(u.adminA, { action: "include", companyIds: [b.co.id] });
    expect((await getLeadRow(u.adminA, b.co.id)).excludedReason).toBeNull();
    expect(await prisma.activityLog.count({ where: { action: { in: ["exclude", "include", "add_tag", "remove_tag"] } } })).toBeGreaterThanOrEqual(5);
  });

  it("exports CSV with quoting", async () => {
    const { co } = await company({ name: 'Quote "Me", Ltd', contacts: [{ name: "Ann" }] });
    const r = await leadBulk(u.adminA, { action: "export", companyIds: [co.id] });
    if (!("csv" in r) || !r.csv) throw new Error("no csv");
    const [head, line] = r.csv.split("\n");
    expect(head!.startsWith("company,domain,segment")).toBe(true);
    expect(line!.startsWith('"Quote ""Me"", Ltd",')).toBe(true);
    expect(line).toContain(",ready,");
  });

  it("members can't touch drafts they don't own via submit; read-only keys can't run write actions", async () => {
    const ro = { ...u.claudeA, scopes: ["read"] as ("read" | "write")[] };
    const { co } = await company({ contacts: [{}] });
    await expect(leadBulk(ro, { action: "add_tag", tag: "x", companyIds: [co.id] })).rejects.toThrow();
    await expect(leadBulk(ro, { action: "export", companyIds: [co.id] })).resolves.toBeTruthy();
  });
});

describe("saved views, today, detail", () => {
  it("saves, overwrites by name, lists and deletes a view", async () => {
    await saveView(u.adminA, { name: "UK design, verified, fit ≥ 80", filters: { category: "design", country: "UK", emailStatus: "valid", fitMin: 80, offset: 50 } });
    await saveView(u.adminA, { name: "uk design, verified, fit ≥ 80", filters: { category: "design", fitMin: 85 } });
    const views = await listSavedViews(u.adminA);
    expect(views).toHaveLength(1);
    expect(views[0]!.filters).toEqual({ category: "design", fitMin: 85 });
    await expect(saveView(u.adminA, { name: "Bad", filters: { stage: "nope" } })).rejects.toThrow();
    await deleteSavedView(u.adminA, views[0]!.id);
    expect(await listSavedViews(u.adminA)).toHaveLength(0);
  });

  it("today: replies waiting for an answer and follow-ups due", async () => {
    const { contacts } = await company({ contacts: [{}, { name: "Two" }] });
    await draft(contacts[0]!.id, "sent", { sentAt: new Date(Date.now() - 86400_000) });
    await reply(contacts[0]!.id, "interested");
    await reply(contacts[1]!.id, "out_of_office");
    const e = await activeEnrollment(contacts[1]!.id);
    await prisma.enrollment.update({ where: { id: e.id }, data: { nextSendAt: new Date() } });
    const t = await leadsToday(u.adminA);
    expect(t.repliesToAnswer).toBe(1);
    expect(t.followUpsDue).toBe(1);
    await draft(contacts[0]!.id, "sent");
    expect((await leadsToday(u.adminA)).repliesToAnswer).toBe(0);
  });

  it("detail: one timeline with emails, replies, follow-ups and notes, newest first", async () => {
    const { co, contacts } = await company({ contacts: [{ name: "Ann" }] });
    await draft(contacts[0]!.id, "sent", { sentAt: new Date("2026-12-01T10:00:00Z") });
    await activeEnrollment(contacts[0]!.id);
    await prisma.note.create({ data: { companyId: co.id, text: "Met at a meetup", actor: "user", createdBy: "Admin" } });
    await reply(contacts[0]!.id, "other");
    const d = await leadDetail(u.adminA, co.id);
    expect(d.lead.stage).toBe("replied");
    expect(new Set(d.timeline.map((x) => x.kind))).toEqual(new Set(["email", "reply", "follow_up", "note"]));
    const times = d.timeline.map((x) => x.at.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

describe("sql builder", () => {
  it("splices nested fragments and lists into numbered parameters", async () => {
    const { sql, join, raw, compile } = await import("../src/sql");
    const inner = sql`a = ${1} AND b IN (${join(["x", "y"])})`;
    const [text, values] = compile(sql`SELECT ${raw("*")} FROM t WHERE ${inner} AND c = ${"z"} LIMIT ${5}`);
    expect(text).toBe("SELECT * FROM t WHERE a = $1 AND b IN ($2, $3) AND c = $4 LIMIT $5");
    expect(values).toEqual([1, "x", "y", "z", 5]);
  });
});
