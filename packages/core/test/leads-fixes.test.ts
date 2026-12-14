import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { startFollowUps } from "../src/services/followups";
import { generateDueSteps } from "../src/services/sequences";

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
