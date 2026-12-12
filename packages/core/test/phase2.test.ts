import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { approveDraft, createDraft, requestSend } from "../src/services/emails";
import { createMailbox } from "../src/services/mailboxes";
import { dispatchDue } from "../src/services/sending";
import { setSender } from "../src/email/mailer";
import { createSequence, enrollContacts, generateDueSteps } from "../src/services/sequences";
import { decideApproval } from "../src/services/approvals";
import { classifyReply, listInbox, processInbound } from "../src/services/inbox";
import { rescheduleDraft, unscheduleDraft } from "../src/services/scheduling";

let u: Awaited<ReturnType<typeof makeUsers>>;
const sent: { to: string; subject: string; headers: Record<string, string>; messageId?: string }[] = [];

beforeEach(async () => {
  await reset();
  u = await makeUsers();
  sent.length = 0;
  setSender(async (_cfg, m) => {
    sent.push({ to: m.to, subject: m.rendered.subject, headers: m.rendered.headers, messageId: m.messageId });
    return { messageId: m.messageId ?? "<x@test>", accepted: [m.to], rejected: [] };
  });
});
afterEach(() => setSender(null));

// an always-open mailbox so tests don't depend on the clock
async function mailbox(over: Record<string, unknown> = {}) {
  return createMailbox(u.adminA, {
    address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456", signatureHtml: "<p>Hafiz</p>",
    windowStart: "00:00", windowEnd: "23:59", sendDays: [1, 2, 3, 4, 5, 6, 7], minGapMinutes: 0, maxGapMinutes: 0, warmupEnabled: false, ...over,
  });
}
async function lead(email = "amelia@northlight.example", country = "UK") {
  return createLead(u.adminA, { company: { name: email.split("@")[1], domain: email.split("@")[1], country }, contact: { firstName: email.split("@")[0], email, emailStatus: "valid" } });
}
async function anytime() {
  // recipient business hours off for deterministic tests
  await prisma.setting.upsert({ where: { key: "enforceRecipientHours" }, create: { key: "enforceRecipientHours", value: "false" }, update: { value: "false" } });
}
const later = () => new Date(Date.now() + 5 * 60_000);

describe("sending", () => {
  it("sends a due email once, records the message, threads and moves the deal", async () => {
    await anytime();
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi {{first_name}}", bodyHtml: "<p>Hello</p>" });
    const a = await approveDraft(u.adminA, d.id);
    expect(a.status).toBe("scheduled");
    const res = await dispatchDue({ now: later() });
    expect(res).toEqual([{ id: d.id, outcome: "sent" }]);
    expect(await dispatchDue({ now: later() })).toEqual([]); // never twice
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers["List-Unsubscribe"]).toBeTruthy();
    const msg = await prisma.message.findFirst({ where: { direction: "outbound" } });
    expect(msg?.messageIdHeader).toBe(sent[0]!.messageId);
    expect((await prisma.deal.findFirst())?.stage).toBe("contacted");
    expect((await prisma.emailDraft.findUnique({ where: { id: d.id } }))?.status).toBe("sent");
  });

  it("refuses at send time if the contact unsubscribed after approval", async () => {
    await anytime();
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await approveDraft(u.adminA, d.id);
    await prisma.contact.update({ where: { id: r.contact!.id }, data: { unsubscribed: true } });
    const res = await dispatchDue({ now: later() });
    expect(res[0]!.outcome).toBe("failed");
    expect(sent).toHaveLength(0);
  });

  it("marks hard bounces and retries temporary failures", async () => {
    await anytime();
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await approveDraft(u.adminA, d.id);
    setSender(async () => { throw Object.assign(new Error("Connection timeout"), { code: "ETIMEDOUT" }); });
    expect((await dispatchDue({ now: later() }))[0]!.outcome).toBe("retry");
    expect((await prisma.emailDraft.findUnique({ where: { id: d.id } }))?.status).toBe("scheduled");
    setSender(async () => { throw Object.assign(new Error("550 5.1.1 User unknown"), { responseCode: 550 }); });
    expect((await dispatchDue({ now: new Date(Date.now() + 15 * 60_000) }))[0]!.outcome).toBe("failed");
    expect((await prisma.contact.findUnique({ where: { id: r.contact!.id } }))?.emailStatus).toBe("bounced");
  });

  it("never sends more than the day's cap; the rest roll to the next day", async () => {
    await anytime();
    await mailbox({ dailyCap: 2 });
    const ids: string[] = [];
    for (const e of ["a@one.example", "b@two.example", "c@three.example"]) {
      const r = await lead(e);
      const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
      ids.push((await approveDraft(u.adminA, d.id)).id);
    }
    const drafts = await prisma.emailDraft.findMany({ where: { id: { in: ids } }, orderBy: { scheduledAt: "asc" } });
    const days = new Set(drafts.map((x) => x.scheduledAt!.toISOString().slice(0, 10)));
    expect(days.size).toBe(2);
  });

  it("admins can reschedule to an exact time and unschedule", async () => {
    await anytime();
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await approveDraft(u.adminA, d.id);
    const at = new Date(Date.now() + 3 * 86_400_000);
    at.setUTCSeconds(0, 0);
    const re = await rescheduleDraft(u.adminA, d.id, { mode: "exact", at: at.toISOString() });
    expect(re.draft.scheduledAt?.toISOString()).toBe(at.toISOString());
    await expect(rescheduleDraft(u.claudeA, d.id, { mode: "slot" })).rejects.toMatchObject({ code: "forbidden" });
    expect((await unscheduleDraft(u.adminA, d.id)).status).toBe("draft");
  });

  it("Claude's send request waits for approval with its preferred time", async () => {
    await anytime();
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    const pref = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const res = await requestSend(u.claudeA, d.id, { preferredAt: pref });
    expect(res.status).toBe("pending_approval");
    expect(await dispatchDue({ now: new Date(Date.now() + 5 * 86_400_000) })).toEqual([]);
    const approval = await prisma.approval.findFirstOrThrow({ where: { action: "send_email" } });
    await decideApproval(u.adminA, approval.id, "approve");
    const after = await prisma.emailDraft.findUniqueOrThrow({ where: { id: d.id } });
    expect(after.status).toBe("scheduled");
    expect(after.scheduledAt!.getTime()).toBeGreaterThanOrEqual(new Date(pref).getTime());
  });
});

describe("sequences", () => {
  async function seq() {
    const m = await mailbox();
    return createSequence(u.adminA, {
      name: "Agency intro", mailboxId: m.id,
      steps: [
        { delayDays: 0, subject: "Dev capacity for {{company}}?", bodyTemplate: "Hi {{first_name|there}},\n\nQuick one." },
        { delayDays: 3, sendTime: "10:00", subject: "", bodyTemplate: "Floating this back up.", threaded: true },
      ],
    });
  }

  it("Claude's enrollment needs approval; admin enrollment is direct and skips unsafe contacts", async () => {
    const s = await seq();
    const a = await lead("a@one.example");
    const b = await lead("b@two.example");
    await prisma.contact.update({ where: { id: b.contact!.id }, data: { unsubscribed: true } });
    const req = await enrollContacts(u.claudeA, { sequenceId: s.id, contactIds: [a.contact!.id] });
    expect(req.status).toBe("pending_approval");
    expect(await prisma.enrollment.count()).toBe(0);
    await decideApproval(u.adminA, (req as { approvalId: string }).approvalId, "approve");
    expect(await prisma.enrollment.count()).toBe(1);
    const direct = await enrollContacts(u.adminA, { sequenceId: s.id, contactIds: [a.contact!.id, b.contact!.id] });
    expect(direct.skipped.map((x) => x.reason).sort()).toEqual(["already enrolled", "unsubscribed"]);
  });

  it("writes step 1 into the approval queue, then step 2 threaded after step 1 is sent", async () => {
    await anytime();
    const s = await seq();
    const a = await lead("a@one.example");
    await enrollContacts(u.adminA, { sequenceId: s.id, contactIds: [a.contact!.id] });
    expect((await generateDueSteps()).created).toBe(1);
    expect((await generateDueSteps()).created).toBe(0); // idempotent
    const step1 = await prisma.emailDraft.findFirstOrThrow({ where: { stepNo: 1 } });
    expect(step1.status).toBe("pending_approval");
    await approveDraft(u.adminA, step1.id);
    await dispatchDue({ now: later() });
    const e = await prisma.enrollment.findFirstOrThrow();
    expect(e.currentStep).toBe(2);
    expect(e.nextSendAt!.getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
    expect((await generateDueSteps({ now: new Date(e.nextSendAt!.getTime() - 3600_000) })).created).toBe(1);
    const step2 = await prisma.emailDraft.findFirstOrThrow({ where: { stepNo: 2 } });
    expect(step2.subject).toBe("Re: Dev capacity for {{company}}?");
    expect(step2.inReplyToId).not.toBeNull();
  });

  it("stops on reply, moves the deal to Replied and cancels the next step", async () => {
    await anytime();
    const s = await seq();
    const a = await lead("a@one.example");
    await enrollContacts(u.adminA, { sequenceId: s.id, contactIds: [a.contact!.id] });
    await generateDueSteps();
    const step1 = await prisma.emailDraft.findFirstOrThrow({ where: { stepNo: 1 } });
    await approveDraft(u.adminA, step1.id);
    await dispatchDue({ now: later() });
    const e = await prisma.enrollment.findFirstOrThrow();
    await generateDueSteps({ now: new Date(e.nextSendAt!.getTime() - 3600_000) });
    const out = await prisma.message.findFirstOrThrow({ where: { direction: "outbound" } });
    const msg = await processInbound(out.mailboxId!, { from: "a@one.example", subject: "Re: Dev capacity", text: "Sounds good, let's book a call.", inReplyTo: out.messageIdHeader, references: [out.messageIdHeader!] });
    expect(msg?.classification).toBe("interested");
    expect(msg?.threadId).toBe(out.threadId);
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("replied");
    expect((await prisma.emailDraft.findFirstOrThrow({ where: { stepNo: 2 } })).status).toBe("rejected");
    expect((await prisma.deal.findFirstOrThrow()).stage).toBe("replied");
    expect(await prisma.task.count({ where: { contactId: a.contact!.id } })).toBe(1);
  });

  it("an out-of-office reply doesn't stop the sequence; an unsubscribe reply does and is honoured", async () => {
    const s = await seq();
    const a = await lead("a@one.example");
    await enrollContacts(u.adminA, { sequenceId: s.id, contactIds: [a.contact!.id] });
    const m = await prisma.mailbox.findFirstOrThrow();
    await processInbound(m.id, { from: "a@one.example", subject: "Automatic reply: hello", text: "I'm out of the office", messageId: "<ooo@x>" });
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("active");
    await processInbound(m.id, { from: "a@one.example", subject: "Re: hello", text: "Please take me off your list", messageId: "<unsub@x>" });
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("unsubscribed");
    expect((await prisma.contact.findFirstOrThrow({ where: { id: a.contact!.id } })).unsubscribed).toBe(true);
  });
});

describe("inbox", () => {
  it("ignores mail from non-leads, records bounces, and lets Claude reclassify", async () => {
    await mailbox();
    const a = await lead("a@one.example");
    const m = await prisma.mailbox.findFirstOrThrow();
    expect(await processInbound(m.id, { from: "newsletter@shop.example", subject: "Sale", text: "50% off" })).toBeNull();
    const b = await processInbound(m.id, { from: "mailer-daemon@mx.example", subject: "Undeliverable: hi", text: "Final-Recipient: rfc822; a@one.example\nStatus: 5.1.1", messageId: "<b@x>" });
    expect(b?.isBounce).toBe(true);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: a.contact!.id } })).emailStatus).toBe("bounced");
    const r = await processInbound(m.id, { from: "a@one.example", subject: "Re: hi", text: "Hmm", messageId: "<r@x>" });
    expect(r?.classification).toBe("other");
    await classifyReply(u.claudeA, r!.id, "not_now");
    const inbox = await listInbox(u.adminA, {});
    expect(inbox.messages.find((x) => x.id === r!.id)?.classification).toBe("not_now");
    expect(inbox.messages.find((x) => x.id === r!.id)?.classifiedBy).toBe("claude");
    expect(await processInbound(m.id, { from: "a@one.example", subject: "Re: hi", text: "Hmm", messageId: "<r@x>" })).toBeNull(); // dedupe
  });
});
