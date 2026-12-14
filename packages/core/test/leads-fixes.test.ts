import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { startFollowUps } from "../src/services/followups";
import { generateDueSteps } from "../src/services/sequences";
import { getThread, linkMessageToContact, listInbox, processInbound } from "../src/services/inbox";
import { getLeadRow } from "../src/services/leads";
import { createMailbox } from "../src/services/mailboxes";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

async function sentEmail(daysAgo: number) {
  const r = await createLead(u.adminA, { company: { name: "Spark", domain: "spark.example" }, contact: { firstName: "Cesar", email: "cesar@spark.example" } });
  const sentAt = new Date(Date.now() - daysAgo * 86400_000);
  const d = await prisma.emailDraft.create({
    data: { contactId: r.contact!.id, subject: "Dev capacity", bodyHtml: "<p>Hi</p>", status: "sent", sentAt, messageId: "<first@logicsgrid.test>", authorType: "user", authorName: "Admin", isCold: true },
  });
  const msg = await prisma.message.create({ data: { contactId: r.contact!.id, direction: "outbound", subject: "Dev capacity", messageIdHeader: "<first@logicsgrid.test>", sentAt, threadId: "<first@logicsgrid.test>" } });
  return { contactId: r.contact!.id, draft: d, msg, sentAt };
}

describe("start follow-ups on a sent email", () => {
  it("enrolls at step 2, timed from the original send, and the follow-up threads on its Message-ID", async () => {
    const { draft, msg, sentAt, contactId } = await sentEmail(2);
    const r = await startFollowUps(u.adminA, draft.id);
    expect(r.added).toBe(true);
    const e = await prisma.enrollment.findFirstOrThrow({ where: { contactId } });
    expect(e.currentStep).toBe(2);
    expect(e.nextSendAt!.getTime()).toBe(sentAt.getTime() + 3 * 86400_000);
    expect((await prisma.emailDraft.findUniqueOrThrow({ where: { id: draft.id } })).stepNo).toBe(1);

    const gen = await generateDueSteps();
    expect(gen.created).toBe(1);
    const f = await prisma.emailDraft.findFirstOrThrow({ where: { contactId, stepNo: 2 } });
    expect(f.status).toBe("pending_approval");
    expect(f.subject).toBe("Re: Dev capacity");
    expect(f.inReplyToId).toBe(msg.id);
    expect(f.scheduledAt!.getTime()).toBe(sentAt.getTime() + 3 * 86400_000);
  });

  it("refuses a draft, a second start, and an email they already answered", async () => {
    const { draft, contactId } = await sentEmail(1);
    const unsent = await prisma.emailDraft.create({ data: { contactId, subject: "x", bodyHtml: "x", status: "draft", authorType: "user", authorName: "A" } });
    await expect(startFollowUps(u.adminA, unsent.id)).rejects.toThrow(/Only an email that has been sent/);
    await prisma.message.create({ data: { contactId, direction: "inbound", subject: "Re: Dev capacity", messageIdHeader: "<r@x>" } });
    await expect(startFollowUps(u.adminA, draft.id)).rejects.toThrow(/already replied/);
    await prisma.message.deleteMany({ where: { direction: "inbound" } });
    await startFollowUps(u.adminA, draft.id);
    await expect(startFollowUps(u.adminA, draft.id)).rejects.toThrow(/already part of a sequence/);
  });

  it("is admin only", async () => {
    const { draft } = await sentEmail(1);
    await expect(startFollowUps(u.memberA, draft.id)).rejects.toThrow(/admin/);
  });
});

describe("replies from someone who isn't a contact yet", () => {
  async function setup() {
    const mb = await createMailbox(u.adminA, { address: "me@send.example", username: "me@send.example", password: "pw-123456" });
    const { contactId, draft } = await sentEmail(1);
    await startFollowUps(u.adminA, draft.id);
    return { mb, contactId };
  }

  it("keeps a colleague's reply at a known company, stops its follow-ups and moves the lead to replied", async () => {
    const { mb, contactId } = await setup();
    const co = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    const msg = await processInbound(mb.id, { from: "maria@spark.example", subject: "Re: Dev capacity", text: "Cesar passed this on. Happy to chat next week.", messageId: "<col@spark>" });
    expect(msg).toBeTruthy();
    expect(msg!.contactId).toBeNull();
    expect(msg!.companyId).toBe(co.companyId);
    expect((await prisma.enrollment.findFirstOrThrow({ where: { contactId } })).status).toBe("replied");
    expect((await getLeadRow(u.adminA, co.companyId!)).stage).toBe("interested");
    const inbox = await listInbox(u.adminA, {});
    expect(inbox.messages[0]!.company?.id).toBe(co.companyId);
    const t = await getThread(u.adminA, msg!.id);
    expect(t.company?.contacts.map((c) => c.email)).toEqual(["cesar@spark.example"]);
  });

  it("still ignores free-mail senders and unknown domains", async () => {
    const { mb } = await setup();
    expect(await processInbound(mb.id, { from: "someone@gmail.com", subject: "Hi", text: "x", messageId: "<g@x>" })).toBeNull();
    expect(await processInbound(mb.id, { from: "a@unknown.example", subject: "Hi", text: "x", messageId: "<u@x>" })).toBeNull();
  });

  it("links the reply to a new contact (and other mail from that address), or to an existing one", async () => {
    const { mb, contactId } = await setup();
    const co = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    const a = await processInbound(mb.id, { from: "maria@spark.example", subject: "Re: Dev capacity", text: "Tell me more", messageId: "<a@spark>" });
    await processInbound(mb.id, { from: "maria@spark.example", subject: "One more thing", text: "And pricing?", messageId: "<b@spark>" });
    const r = await linkMessageToContact(u.adminA, a!.id, { create: { firstName: "Maria", title: "Ops" } });
    expect(r.messagesLinked).toBe(2);
    const maria = await prisma.contact.findUniqueOrThrow({ where: { id: r.contactId } });
    expect(maria).toMatchObject({ email: "maria@spark.example", companyId: co.companyId, firstName: "Maria", emailStatus: "valid" });
    await expect(linkMessageToContact(u.adminA, a!.id, { contactId })).rejects.toThrow(/already linked/);

    const b = await processInbound(mb.id, { from: "ops@spark.example", subject: "Re", text: "x", messageId: "<c@spark>" });
    await linkMessageToContact(u.adminA, b!.id, { contactId });
    expect((await prisma.message.findUniqueOrThrow({ where: { id: b!.id } })).contactId).toBe(contactId);
  });
});
