import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createCompany, deleteCompany, listCompanies } from "../src/services/companies";
import { createContact, updateContact } from "../src/services/contacts";
import { bulkImport, createLead } from "../src/services/leads";
import { moveDealStage } from "../src/services/deals";
import { addNote } from "../src/services/work";
import { approveDraft, createDraft, rejectDraft, submitDraft, updateDraft, bulkApprove } from "../src/services/emails";
import { decideApproval, getApprovalStatus } from "../src/services/approvals";
import { createMailbox, mailboxCredentials } from "../src/services/mailboxes";
import { actorFromApiKey, createApiKey, login, sessionUser, setupFirstAdmin } from "../src/services/auth";
import { createTemplate, updateTemplate } from "../src/services/templates";
import { unsubscribeByToken } from "../src/services/unsubscribe";
import { unsubscribeToken } from "../src/email/render";
import { AppError } from "../src/errors";

let u: Awaited<ReturnType<typeof makeUsers>>;

beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

async function lead(email = "amelia@northlight.example") {
  const r = await createLead(u.adminA, {
    company: { name: "Northlight", domain: "https://www.northlight.example/" },
    contact: { firstName: "Amelia", email, emailStatus: "valid" },
  });
  return r;
}

async function mailbox() {
  return createMailbox(u.adminA, { address: "hafiz@send.example", username: "hafiz@send.example", password: "s3cret-pass", signatureHtml: "<p>Hafiz</p>" });
}

describe("leads", () => {
  it("dedupes companies by normalised domain and creates a New deal", async () => {
    const r = await lead();
    expect(r.company.domain).toBe("northlight.example");
    expect(r.deal?.stage).toBe("new");
    await expect(createCompany(u.adminA, { name: "Dup", domain: "northlight.example" })).rejects.toMatchObject({ code: "conflict" });
    const again = await createLead(u.adminA, { company: { name: "Again", domain: "NORTHLIGHT.example" } });
    expect(again.companyCreated).toBe(false);
    expect(await prisma.deal.count()).toBe(1);
  });

  it("rejects duplicate contact emails", async () => {
    const r = await lead();
    await expect(createContact(u.adminA, { companyId: r.company.id, email: "AMELIA@northlight.example" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("imports rows, dedupes by domain and email, and reports bad rows", async () => {
    const res = await bulkImport(u.claudeA, [
      { companyName: "A", website: "https://a.example", fullName: "Ann Smith", email: "ann@a.example", fitScore: "80" },
      { companyName: "A again", domain: "www.a.example", email: "bob@a.example" },
      { companyName: "A dup contact", domain: "a.example", email: "ann@a.example" },
      { companyName: "Gmail only", email: "someone@gmail.com" },
      { companyName: "B", email: "cat@b.example" },
      { email: "nobody@gmail.com" },
    ]);
    // "Gmail only" has no website: it's kept, matched by name
    expect(res.companiesCreated).toBe(3);
    expect(res.contactsCreated).toBe(4);
    expect(res.contactsSkipped).toBe(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.row).toBe(6);
    const noSite = await prisma.company.findFirst({ where: { name: "Gmail only" } });
    expect(noSite?.domain).toBeNull();
    const a = await prisma.company.findUnique({ where: { domain: "a.example" }, include: { contacts: true } });
    expect(a?.fitScore).toBe(80);
    expect(a?.contacts.find((c) => c.email === "ann@a.example")?.firstName).toBe("Ann");
    const logs = await prisma.activityLog.count({ where: { actor: "claude", action: "import" } });
    expect(logs).toBe(7);
  });

  it("filters by stage and fit", async () => {
    const r = await lead();
    await createLead(u.adminA, { company: { name: "Low", domain: "low.example", fitScore: 20 } });
    await moveDealStage(u.adminA, r.deal!.id, "meeting");
    expect((await listCompanies(u.adminA, { stage: "meeting" })).total).toBe(1);
    expect((await listCompanies(u.adminA, { minFit: 50 })).total).toBe(0);
  });
});

describe("activity log and soft deletes", () => {
  it("logs every write with the right actor", async () => {
    const r = await lead();
    await addNote(u.claudeA, { companyId: r.company.id, text: "Researched: 6 staff, no in-house dev" });
    await moveDealStage(u.claudeA, r.deal!.id, "researched");
    const claudeLogs = await prisma.activityLog.findMany({ where: { actor: "claude" } });
    expect(claudeLogs.map((l) => l.action).sort()).toEqual(["create", "move_stage"]);
    expect(claudeLogs[0]!.actorName).toBe("Claude (test)");
  });

  it("Claude and members get an approval request instead of deleting; admin approval soft-deletes", async () => {
    const r = await lead();
    const res = await deleteCompany(u.claudeA, r.company.id);
    expect(res.pendingApproval).toBe(true);
    expect(await prisma.company.count({ where: { deletedAt: null } })).toBe(1);
    const approvalId = (res as { approvalId: string }).approvalId;
    await expect(decideApproval(u.memberA, approvalId, "approve")).rejects.toMatchObject({ code: "forbidden" });
    await expect(decideApproval(u.claudeA, approvalId, "approve")).rejects.toMatchObject({ code: "forbidden" });
    await decideApproval(u.adminA, approvalId, "approve");
    const c = await prisma.company.findUnique({ where: { id: r.company.id } });
    expect(c?.deletedAt).not.toBeNull(); // soft, row still there
    expect((await getApprovalStatus(u.claudeA, approvalId)).status).toBe("approved");
  });
});

describe("email lifecycle", () => {
  it("Claude drafts and submits; only an admin can approve", async () => {
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Hi {{first_name}}", bodyHtml: "<p>Quick one about {{company}}.</p>" });
    expect(d.authorType).toBe("claude");
    const s = await submitDraft(u.claudeA, d.id);
    expect(s.draft.status).toBe("pending_approval");
    await expect(approveDraft(u.claudeA, d.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(approveDraft(u.memberA, d.id)).rejects.toMatchObject({ code: "forbidden" });
    const a = await approveDraft(u.adminA, d.id);
    expect(a.status).toBe("scheduled");
    expect(a.scheduledAt).not.toBeNull();
    const approval = await prisma.approval.findFirst({ where: { action: "send_email" } });
    expect(approval?.status).toBe("approved");
    const versions = await prisma.emailVersion.findMany({ where: { draftId: d.id }, orderBy: { version: "asc" } });
    expect(versions.map((v) => v.event)).toEqual(["created", "submitted", "scheduled"]);
  });

  it("reject returns the email to its author with a comment; editing makes it a draft again", async () => {
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.memberA, { contactId: r.contact!.id, subject: "Hello", bodyHtml: "<p>Hi {{first_name|there}}</p>" });
    await submitDraft(u.memberA, d.id);
    await expect(rejectDraft(u.adminA, d.id, "")).rejects.toMatchObject({ code: "bad_request" });
    const rej = await rejectDraft(u.adminA, d.id, "Shorter subject please");
    expect(rej.status).toBe("rejected");
    expect(rej.rejectionComment).toBe("Shorter subject please");
    await expect(updateDraft(u.claudeA, d.id, { subject: "x" })).rejects.toMatchObject({ code: "forbidden" });
    const edited = await updateDraft(u.memberA, d.id, { subject: "Hi" });
    expect(edited.status).toBe("draft");
  });

  it("blocks submission to unsubscribed or bounced contacts and on empty merge fields", async () => {
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>{{custom_line}}</p>" });
    await expect(submitDraft(u.claudeA, d.id)).rejects.toMatchObject({ code: "rule_violation" });
    await updateDraft(u.claudeA, d.id, { bodyHtml: "<p>Hello there</p>" });
    await updateContact(u.adminA, r.contact!.id, { unsubscribed: true });
    try {
      await submitDraft(u.claudeA, d.id);
      throw new Error("should have failed");
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      const checks = (e as AppError).details as { checks: { id: string; level: string }[] };
      expect(checks.checks.find((c) => c.id === "recipient")?.level).toBe("error");
    }
    await updateContact(u.adminA, r.contact!.id, { unsubscribed: false, emailStatus: "bounced" });
    await expect(submitDraft(u.claudeA, d.id)).rejects.toMatchObject({ code: "rule_violation" });
  });

  it("enforces the mailbox daily cap: exact times are refused, slots roll to the next day", async () => {
    const r = await lead();
    const m = await mailbox();
    await prisma.mailbox.update({ where: { id: m.id }, data: { dailyCap: 1 } });
    const r2 = await createLead(u.adminA, { company: { name: "Two", domain: "two.example" }, contact: { firstName: "Tess", email: "tess@two.example", emailStatus: "valid" } });
    const d1 = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "One", bodyHtml: "<p>Hello</p>" });
    const d2 = await createDraft(u.adminA, { contactId: r2.contact!.id, subject: "Two", bodyHtml: "<p>Hello</p>" });
    const when = new Date(Date.UTC(2030, 0, 15, 10));
    expect((await approveDraft(u.adminA, d1.id, { mode: "exact", at: when.toISOString() })).status).toBe("scheduled");
    await expect(approveDraft(u.adminA, d2.id, { mode: "exact", at: new Date(Date.UTC(2030, 0, 15, 14)).toISOString() })).rejects.toThrow(/cap/);
    const slot = await approveDraft(u.adminA, d2.id, { at: new Date(Date.UTC(2030, 0, 15, 14)).toISOString() });
    expect(slot.status).toBe("scheduled");
    expect(slot.scheduledAt!.toISOString().slice(0, 10)).toBe("2030-01-16");
  });

  it("bulk approve reports per-email failures", async () => {
    const r = await lead();
    await mailbox();
    const ok = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Ok", bodyHtml: "<p>Hello</p>" });
    await submitDraft(u.claudeA, ok.id);
    const res = await bulkApprove(u.adminA, [ok.id, "missing-id"]);
    expect(res.find((x) => x.id === ok.id)?.ok).toBe(true);
    expect(res.find((x) => x.id === "missing-id")?.ok).toBe(false);
  });

  it("records the template version a draft started from", async () => {
    const r = await lead();
    const t = await createTemplate(u.adminA, { name: "T", subject: "S1", bodyHtml: "<p>B1</p>" });
    await updateTemplate(u.adminA, t.id, { bodyHtml: "<p>B2</p>" });
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, templateId: t.id });
    expect(d.templateVersion).toBe(2);
    expect(d.bodyHtml).toBe("<p>B2</p>");
  });

  it("unsubscribe link unsubscribes and cancels queued emails", async () => {
    const r = await lead();
    await mailbox();
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await submitDraft(u.claudeA, d.id);
    expect((await unsubscribeByToken(unsubscribeToken(r.contact!.id))).ok).toBe(true);
    expect((await prisma.contact.findUnique({ where: { id: r.contact!.id } }))?.unsubscribed).toBe(true);
    expect((await prisma.emailDraft.findUnique({ where: { id: d.id } }))?.status).toBe("rejected");
    expect((await unsubscribeByToken("bad.token")).ok).toBe(false);
  });
});

describe("auth and secrets", () => {
  it("encrypts mailbox passwords at rest", async () => {
    const m = await mailbox();
    const row = await prisma.mailbox.findUnique({ where: { id: m.id } });
    expect(row?.passwordEnc).not.toContain("s3cret-pass");
    expect((await mailboxCredentials(m.id)).password).toBe("s3cret-pass");
    expect(m).not.toHaveProperty("passwordEnc");
  });

  it("API keys resolve to scoped actors and can be revoked", async () => {
    const k = await createApiKey(u.adminA, { name: "Claude", scopes: ["read"] });
    const actor = await actorFromApiKey(k.key);
    expect(actor?.type).toBe("claude");
    expect(actor?.scopes).toEqual(["read"]);
    await expect(createCompany(actor!, { name: "X", domain: "x.example" })).rejects.toMatchObject({ code: "forbidden" });
    await prisma.apiKey.update({ where: { id: k.id }, data: { revokedAt: new Date() } });
    expect(await actorFromApiKey(k.key)).toBeNull();
    expect(await actorFromApiKey("lgc_nope.nope")).toBeNull();
    await expect(createApiKey(u.memberA, { name: "x", scopes: ["read"] })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("first-admin setup runs once; sessions need TOTP when 2FA is on", async () => {
    await expect(setupFirstAdmin({ email: "x@y.dev", name: "X", password: "long-enough-pw" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(login("admin@test.dev", "wrong-password")).rejects.toMatchObject({ code: "unauthorized" });
    const s = await login("admin@test.dev", "password-123456");
    expect((await sessionUser(s.token))?.user.email).toBe("admin@test.dev");
    await prisma.user.update({ where: { email: "admin@test.dev" }, data: { totpEnabled: true } });
    const s2 = await login("admin@test.dev", "password-123456");
    expect(s2.needsTotp).toBe(true);
    expect(await sessionUser(s2.token)).toBeNull();
  });
});
