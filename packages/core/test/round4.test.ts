import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { updateCompany } from "../src/services/companies";
import { approveDraft, bulkApprove, createDraft, previewBulkApprove } from "../src/services/emails";
import { createMailbox } from "../src/services/mailboxes";
import { dispatchDue } from "../src/services/sending";
import { setSender } from "../src/email/mailer";
import { generateDueSteps } from "../src/services/sequences";
import { processInbound } from "../src/services/inbox";
import { updateSettings } from "../src/services/settings";
import { moveDealStage, pipeline } from "../src/services/deals";
import { reconcileDealStages } from "../src/services/deal-flow";
import { presetTime, planSend } from "../src/services/scheduling";
import { zonedParts } from "../src/email/timezone";

let u: Awaited<ReturnType<typeof makeUsers>>;
const sent: { to: string; subject: string }[] = [];

beforeEach(async () => {
  await reset();
  u = await makeUsers();
  sent.length = 0;
  setSender(async (_cfg, m) => {
    sent.push({ to: m.to, subject: `${m.subjectPrefix ?? ""}${m.rendered.subject}` });
    return { messageId: m.messageId ?? "<x@test>", accepted: [m.to], rejected: [] };
  });
  await prisma.setting.upsert({ where: { key: "enforceRecipientHours" }, create: { key: "enforceRecipientHours", value: "false" }, update: { value: "false" } });
});
afterEach(() => setSender(null));

async function mailbox(over: Record<string, unknown> = {}) {
  return createMailbox(u.adminA, {
    address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456", timezone: "UTC",
    windowStart: "00:00", windowEnd: "23:59", sendDays: [1, 2, 3, 4, 5, 6, 7], minGapMinutes: 0, maxGapMinutes: 0, warmupEnabled: false, ...over,
  });
}
async function lead(name: string, first: string) {
  const dom = `${name.toLowerCase()}.example`;
  return createLead(u.adminA, { company: { name, domain: dom, country: "UK" }, contact: { firstName: first, email: `${first.toLowerCase()}@${dom}`, emailStatus: "valid" } });
}
const stageOf = async (companyId: string) => (await prisma.deal.findFirstOrThrow({ where: { companyId } })).stage;

describe("pipeline moves on its own", () => {
  it("first send moves New to Contacted, and the card shows the last email and the next follow-up", async () => {
    await mailbox();
    const r = await lead("Spark", "Cesar");
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi {{first_name}}", bodyHtml: "<p>Hello</p>" });
    await approveDraft(u.adminA, d.id, { mode: "now" }); // test sends get no follow-ups
    expect(await prisma.enrollment.count()).toBe(0);
    await dispatchDue({ now: new Date(Date.now() + 1000) });
    expect(await stageOf(r.company.id)).toBe("contacted");
    const log = await prisma.activityLog.findFirst({ where: { entity: "deal", action: "move_stage" } });
    expect(log?.actorName).toBe("Pipeline automation");

    const card = (await pipeline(u.adminA)).find((c) => c.stage === "contacted")!.deals[0]!;
    expect(card.outreach.lastSent).toMatchObject({ subject: "Hi Cesar", to: "Cesar" });
    expect(card.outreach.badEmails).toEqual([]);
  });

  it("research done moves New to Researched; not interested and unsubscribe move to Lost with a reason", async () => {
    const mb = await mailbox();
    const a = await lead("Alpha", "Ann");
    await updateCompany(u.claudeA, a.company.id, { researchStatus: "done" });
    expect(await stageOf(a.company.id)).toBe("researched");

    await processInbound(mb.id, { from: "ann@alpha.example", subject: "Re: hello", text: "Thanks, but we're not interested.", messageId: "<n1@x>" });
    const deal = await prisma.deal.findFirstOrThrow({ where: { companyId: a.company.id } });
    expect(deal).toMatchObject({ stage: "lost", lostReason: "not_interested" });

    const b = await lead("Beta", "Bob");
    await processInbound(mb.id, { from: "bob@beta.example", subject: "Re: hello", text: "Please unsubscribe me", messageId: "<u1@x>" });
    expect(await prisma.deal.findFirstOrThrow({ where: { companyId: b.company.id } })).toMatchObject({ stage: "lost", lostReason: "unsubscribed" });

    // moving a lost deal back clears the reason
    await moveDealStage(u.adminA, deal.id, "replied");
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).lostReason).toBeNull();
  });

  it("catches up deals that were emailed or replied to before, without moving any backwards", async () => {
    const mb = await mailbox();
    const a = await lead("Gamma", "Gus");
    const b = await lead("Delta", "Dee");
    const c = await lead("Eps", "Eve");
    for (const [x, dir] of [[a, "outbound"], [b, "inbound"]] as const) {
      await prisma.message.create({ data: { contactId: x.contact!.id, mailboxId: mb.id, direction: dir, subject: "hello", fromAddress: "a@x", toAddress: "b@x", sentAt: new Date() } });
    }
    await prisma.deal.updateMany({ where: { companyId: c.company.id }, data: { stage: "meeting" } });
    await prisma.message.create({ data: { contactId: c.contact!.id, mailboxId: mb.id, direction: "outbound", subject: "hello", fromAddress: "a@x", toAddress: "b@x", sentAt: new Date() } });
    expect((await reconcileDealStages()).moved).toBe(2);
    expect([await stageOf(a.company.id), await stageOf(b.company.id), await stageOf(c.company.id)]).toEqual(["contacted", "replied", "meeting"]);
    expect((await reconcileDealStages()).moved).toBe(0);
    // a deal moved back by hand stays put
    const dealA = await prisma.deal.findFirstOrThrow({ where: { companyId: a.company.id } });
    await moveDealStage(u.adminA, dealA.id, "new");
    expect((await reconcileDealStages()).moved).toBe(0);
    expect(await stageOf(a.company.id)).toBe("new");
  });

  it("a bounce flags the card and stops the follow-ups", async () => {
    const mb = await mailbox();
    const r = await lead("Zeta", "Zed");
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hello", bodyHtml: "<p>Hi</p>" });
    const a = await approveDraft(u.adminA, d.id);
    await dispatchDue({ now: new Date(a.scheduledAt!.getTime() + 1000) });
    expect(await prisma.enrollment.count({ where: { status: "active" } })).toBe(1);
    await processInbound(mb.id, { from: "mailer-daemon@send.example", subject: "Undelivered Mail Returned to Sender", text: "Delivery to zed@zeta.example failed permanently. 550 5.1.1 user unknown", messageId: "<b1@x>" });
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("bounced");
    const card = (await pipeline(u.adminA)).flatMap((c) => c.deals).find((x) => x.companyId === r.company.id)!;
    expect(card.outreach.badEmails).toEqual(["Zed"]);
  });
});

describe("follow-ups queued on approval", () => {
  it("approving a first email adds day 3 and day 7 follow-ups that thread, wait for approval and stop on a reply", async () => {
    const mb = await mailbox();
    const r = await lead("Spark", "Cesar");
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Dev capacity", bodyHtml: "<p>Hi</p>" });
    const a = await approveDraft(u.adminA, d.id);
    expect(a.followUps).toMatchObject({ added: true, sequenceId: expect.any(String), nextSendAt: null });
    const seq = await prisma.sequence.findFirstOrThrow({ include: { steps: { orderBy: { stepNo: "asc" } } } });
    expect(seq.steps.map((s) => s.delayDays)).toEqual([0, 3, 4]);

    const sendAt = new Date(a.scheduledAt!.getTime() + 1000);
    await dispatchDue({ now: sendAt });
    const e = await prisma.enrollment.findFirstOrThrow();
    expect(e.currentStep).toBe(2);
    expect(Math.round((e.nextSendAt!.getTime() - sendAt.getTime()) / 86_400_000)).toBe(3);

    // the card shows the follow-up date
    const card = (await pipeline(u.adminA)).flatMap((c) => c.deals).find((x) => x.companyId === r.company.id)!;
    expect(card.outreach.next).toMatchObject({ kind: "follow_up", stepNo: 2 });

    // written 24h before it's due, as a reply in the same thread, waiting for approval
    expect((await generateDueSteps({ now: new Date(e.nextSendAt!.getTime() - 3600_000) })).created).toBe(1);
    const step2 = await prisma.emailDraft.findFirstOrThrow({ where: { stepNo: 2 } });
    expect(step2).toMatchObject({ subject: "Re: Dev capacity", status: "pending_approval" });
    expect(step2.inReplyToId).not.toBeNull();

    await processInbound(mb.id, { from: "cesar@spark.example", subject: "Re: Dev capacity", text: "Sounds good, let's talk.", messageId: "<r1@x>" });
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("replied");
    expect((await prisma.emailDraft.findUniqueOrThrow({ where: { id: step2.id } })).status).toBe("rejected");
  });

  it("can be switched off, and skips a second person at a company already in follow-ups", async () => {
    await mailbox();
    const r = await lead("Spark", "Cesar");
    const p2 = await createLead(u.adminA, { company: { name: "Spark", domain: "spark.example" }, contact: { firstName: "Pia", email: "pia@spark.example", emailStatus: "valid" } });
    const d1 = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "A", bodyHtml: "<p>Hi</p>" });
    const d2 = await createDraft(u.adminA, { contactId: p2.contact!.id, subject: "B", bodyHtml: "<p>Hi</p>" });
    expect((await approveDraft(u.adminA, d1.id)).followUps?.added).toBe(true);
    expect((await approveDraft(u.adminA, d2.id)).followUps).toMatchObject({ added: false, reason: expect.stringMatching(/company already in a sequence/) });

    await updateSettings(u.adminA, { followUpsByDefault: "false" });
    const c = await lead("Other", "Olu");
    const d3 = await createDraft(u.adminA, { contactId: c.contact!.id, subject: "C", bodyHtml: "<p>Hi</p>" });
    expect((await approveDraft(u.adminA, d3.id)).followUps).toBeNull();
  });
});

describe("one-click scheduling", () => {
  it("next weekday morning is 09:00 on a Mon-Fri in the recipient's zone", () => {
    const sat = new Date("2026-12-12T15:00:00Z"); // a Saturday
    const t = presetTime("next_weekday_morning", "Europe/London", "09:00", sat);
    expect(t.toISOString()).toBe("2026-12-14T09:00:00.000Z");
    const ny = presetTime("tomorrow_morning", "America/New_York", "09:00", sat);
    expect(zonedParts(ny, "America/New_York")).toMatchObject({ day: 13, hour: 9, minute: 0 });
  });

  it("weekdays only keeps a slot off the weekend even when the mailbox allows it", async () => {
    const mb = await mailbox();
    const r = await lead("Wk", "Wes");
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "x", bodyHtml: "<p>x</p>", mailboxId: mb.id });
    const draft = await prisma.emailDraft.findUniqueOrThrow({ where: { id: d.id }, include: { contact: { include: { company: true } } } });
    const plan = await planSend(prisma, draft, { mode: "slot", at: "2026-12-19T10:00", timezone: "UTC", weekdaysOnly: true }); // Saturday
    expect(zonedParts(plan.at, "UTC").weekday).toBe(1);
  });

  it("bulk approve spreads emails evenly over the chosen days", async () => {
    await mailbox();
    const ids: string[] = [];
    for (const [i, n] of ["Aa", "Bb", "Cc", "Dd", "Ee", "Ff"].entries()) {
      const r = await lead(`Co${i}`, n);
      ids.push((await createDraft(u.adminA, { contactId: r.contact!.id, subject: "x", bodyHtml: "<p>x</p>" })).id);
    }
    const days = ["2027-01-04", "2027-01-05", "2027-01-06"]; // Mon-Wed
    const res = await bulkApprove(u.adminA, ids, { spreadDays: days, followUps: false });
    expect(res.every((x) => x.ok)).toBe(true);
    const perDay = res.map((x) => x.scheduledAt!.toISOString().slice(0, 10));
    expect(perDay).toEqual(["2027-01-04", "2027-01-04", "2027-01-05", "2027-01-05", "2027-01-06", "2027-01-06"]);
  });

  it("auto spread fills each weekday up to the daily limit, and the preview matches what approval does", async () => {
    await mailbox({ dailyCap: 2 });
    const ids: string[] = [];
    for (const [i, n] of ["Aa", "Bb", "Cc", "Dd", "Ee"].entries()) {
      const r = await lead(`Sp${i}`, n);
      ids.push((await createDraft(u.adminA, { contactId: r.contact!.id, subject: "x", bodyHtml: "<p>x</p>" })).id);
    }
    const preview = await previewBulkApprove(u.adminA, ids, { spread: "weekdays" });
    expect(preview.every((x) => !x.error)).toBe(true);
    const days = preview.map((x) => x.at!.toISOString().slice(0, 10));
    // two a day, weekdays only
    const counts = Object.values(days.reduce<Record<string, number>>((a, d) => ({ ...a, [d]: (a[d] ?? 0) + 1 }), {}));
    expect(counts).toEqual([2, 2, 1]);
    for (const x of preview) expect([0, 6]).not.toContain(x.at!.getUTCDay());
    expect(await prisma.emailDraft.count({ where: { status: "scheduled" } })).toBe(0); // nothing saved

    const res = await bulkApprove(u.adminA, ids, { spread: "weekdays", followUps: false });
    expect(res.map((x) => x.scheduledAt!.toISOString())).toEqual(preview.map((x) => x.at!.toISOString()));
  });
});
