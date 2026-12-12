import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { createContact, updateContact } from "../src/services/contacts";
import { listCompanies, setFitScores, updateCompany } from "../src/services/companies";
import { approveDraft, createDraft, sendTestToSelf, submitDraft, updateDraft } from "../src/services/emails";
import { createMailbox } from "../src/services/mailboxes";
import { dispatchDue } from "../src/services/sending";
import { setSender } from "../src/email/mailer";
import { createSequence, enrollNow } from "../src/services/sequences";
import { classifyReply, processInbound } from "../src/services/inbox";
import { setVerifierKey, verifyContactEmail, mapMillionVerifier, mapZeroBounce } from "../src/services/verify";
import { updateSettings } from "../src/services/settings";
import { renderEmail } from "../src/email/render";
import { actorFromApiKey } from "../src/services/auth";
import { createAuthorizationCode, exchangeToken, registerClient, validateAuthorizeRequest } from "../src/services/oauth";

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
    address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456",
    windowStart: "00:00", windowEnd: "23:59", sendDays: [1, 2, 3, 4, 5, 6, 7], minGapMinutes: 0, maxGapMinutes: 0, warmupEnabled: false, ...over,
  });
}
const fakeFetch = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

describe("company and contact fields", () => {
  it("stores the new company fields and stamps the research date", async () => {
    const r = await createLead(u.claudeA, {
      company: {
        name: "Northlight", domain: "northlight.example", sharedEmail: "Hello@Northlight.example", phone: "+44 20 0000", linkedinUrl: "https://linkedin.com/company/northlight",
        teamSize: 12, platform: "webflow", outsourcingSignal: "likely", isCompetitor: false, researchStatus: "done", customFields: { clutch: 4.8, hubspot: true },
      },
    });
    expect(r.company).toMatchObject({ sharedEmail: "hello@northlight.example", teamSize: 12, platform: "webflow", outsourcingSignal: "likely", researchStatus: "done" });
    expect(r.company.researchedAt).toBeInstanceOf(Date);
    expect(r.company.customFields).toEqual({ clutch: 4.8, hubspot: true });
    await expect(updateCompany(u.claudeA, r.company.id, { platform: "notion" })).rejects.toThrow();
  });

  it("adds a second contact to a company and keeps one primary", async () => {
    const r = await createLead(u.adminA, { company: { name: "Avengr", domain: "avengr.example" }, contact: { firstName: "Zach", email: "zach@avengr.example", isPrimary: true } });
    const second = await createContact(u.claudeA, { companyId: r.company.id, firstName: "Priya", email: "priya@avengr.example", isDecisionMaker: true, isPrimary: true, emailSource: "apollo", phone: "+1 555" });
    expect(second).toMatchObject({ isDecisionMaker: true, isPrimary: true, emailSource: "apollo", phone: "+1 555" });
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: r.contact!.id } })).isPrimary).toBe(false);
  });

  it("accepts a lead with no website and matches it again by name", async () => {
    const a = await createLead(u.claudeA, { company: { name: "Studio No Site" }, contact: { firstName: "Max" } });
    const b = await createLead(u.claudeA, { company: { name: "studio no site" }, contact: { firstName: "Mia" } });
    expect(a.company.domain).toBeNull();
    expect(b.company.id).toBe(a.company.id);
    expect(b.companyCreated).toBe(false);
  });
});

describe("verification gate", () => {
  it("maps provider results", () => {
    expect(mapMillionVerifier({ result: "ok" }).outcome).toBe("valid");
    expect(mapMillionVerifier({ result: "catch_all" }).outcome).toBe("risky");
    expect(mapMillionVerifier({ result: "disposable" }).outcome).toBe("invalid");
    expect(mapZeroBounce({ status: "catch-all" }).outcome).toBe("risky");
    expect(mapZeroBounce({ status: "spamtrap" }).outcome).toBe("invalid");
    expect(() => mapZeroBounce({ error: "Invalid API key" })).toThrow(/Invalid API key/);
  });

  it("won't approve an unverified address when no verifier is set up", async () => {
    await mailbox();
    const r = await createLead(u.adminA, { company: { name: "A", domain: "a.example" }, contact: { firstName: "Ann", email: "ann@a.example" } });
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await expect(approveDraft(u.adminA, d.id)).rejects.toThrow(/isn't verified/);
    await updateSettings(u.adminA, { requireVerifiedEmail: "false" });
    expect((await approveDraft(u.adminA, d.id)).status).toBe("scheduled");
  });

  it("verifies on approval and blocks an invalid address, stopping everything to it", async () => {
    await mailbox();
    await updateSettings(u.adminA, { verifierProvider: "millionverifier" });
    await setVerifierKey(u.adminA, "mv-test-key");
    const r = await createLead(u.adminA, { company: { name: "B", domain: "b.example" }, contact: { firstName: "Bo", email: "bo@b.example" } });
    const res = await verifyContactEmail(u.adminA, r.contact!.id, { fetch: fakeFetch({ result: "invalid", subresult: "mailbox_not_found" }) });
    expect(res.emailStatus).toBe("invalid");
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>" });
    await expect(approveDraft(u.adminA, d.id)).rejects.toThrow(/failed verification|Pre-send checks/);
    // the key is never readable through settings
    const row = await prisma.setting.findUnique({ where: { key: "verifierKeyEnc" } });
    expect(row?.value).not.toContain("mv-test-key");
  });
});

describe("bounces and sequences", () => {
  async function seq() {
    return createSequence(u.adminA, { name: "Intro", steps: [{ delayDays: 0, subject: "Hi {{first_name|there}}", bodyTemplate: "Hello", threaded: false }, { delayDays: 3, subject: "", bodyTemplate: "Bump", threaded: true }] });
  }

  it("allows only one running sequence per company", async () => {
    const mb = await mailbox();
    const s = await seq();
    const r = await createLead(u.adminA, { company: { name: "C", domain: "c.example" }, contact: { firstName: "Cat", email: "cat@c.example", emailStatus: "valid" } });
    const second = await createContact(u.adminA, { companyId: r.company.id, firstName: "Cal", email: "cal@c.example", emailStatus: "valid" });
    const both = await enrollNow(u.adminA, { sequenceId: s.id, contactIds: [r.contact!.id, second.id], mailboxId: mb.id } as never);
    expect(both.enrolled).toBe(1);
    expect(both.skipped[0]!.reason).toMatch(/company already in a sequence/);
    const s2 = await seq();
    const again = await enrollNow(u.adminA, { sequenceId: s2.id, contactIds: [second.id], mailboxId: mb.id } as never);
    expect(again.enrolled).toBe(0);
    expect(again.skipped[0]!.reason).toMatch(/Cat/);
  });

  it("marking a contact bounced stops their sequence and cancels unsent emails", async () => {
    const mb = await mailbox();
    const s = await seq();
    const r = await createLead(u.adminA, { company: { name: "D", domain: "d.example" }, contact: { firstName: "Dee", email: "dee@d.example", emailStatus: "valid" } });
    await enrollNow(u.adminA, { sequenceId: s.id, contactIds: [r.contact!.id], mailboxId: mb.id } as never);
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Hi", bodyHtml: "<p>Hello</p>", mailboxId: mb.id });
    await submitDraft(u.claudeA, d.id);
    await updateContact(u.adminA, r.contact!.id, { emailStatus: "bounced" });
    expect((await prisma.enrollment.findFirstOrThrow()).status).toBe("bounced");
    expect((await prisma.emailDraft.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("rejected");
    expect(await prisma.approval.count({ where: { status: "pending", action: "send_email" } })).toBe(0);
  });

  it("a reply tagged as a bounce by hand marks the contact bounced", async () => {
    await mailbox();
    const r = await createLead(u.adminA, { company: { name: "E", domain: "e.example" }, contact: { firstName: "Eve", email: "eve@e.example", emailStatus: "valid" } });
    const mb = await prisma.mailbox.findFirstOrThrow();
    const m = await processInbound(mb.id, { from: "eve@e.example", subject: "Re: hello", text: "Thanks", messageId: "<in-1@e.example>", date: new Date() } as never);
    await classifyReply(u.claudeA, m!.id, "bounce");
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: r.contact!.id } })).emailStatus).toBe("bounced");
  });
});

describe("drafts, tests and sending now", () => {
  it("Claude can pull its own queued draft back, fix it and resubmit", async () => {
    await mailbox();
    const r = await createLead(u.adminA, { company: { name: "Avengr", domain: "avengr.example" }, contact: { firstName: "Zachary", email: "zach@avengr.example", emailStatus: "valid" } });
    const d = await createDraft(u.claudeA, { contactId: r.contact!.id, subject: "Quick one", bodyHtml: "<p>Hi Zach</p>" });
    await submitDraft(u.claudeA, d.id);
    const after = await updateDraft(u.claudeA, d.id, { bodyHtml: "<p>Hi Zachary</p>" });
    expect(after.status).toBe("draft");
    expect(await prisma.approval.count({ where: { status: "pending" } })).toBe(0);
    await submitDraft(u.claudeA, d.id);
    expect(await prisma.approval.count({ where: { status: "pending" } })).toBe(1);
    // someone else's draft stays off limits
    const other = { ...u.claudeA, id: "key_other" };
    await expect(updateDraft(other, d.id, { subject: "x" })).rejects.toThrow();
  });

  it("test emails take the prefix from settings, or none", async () => {
    await mailbox();
    const r = await createLead(u.adminA, { company: { name: "F", domain: "f.example" }, contact: { firstName: "Fay", email: "fay@f.example", emailStatus: "valid" } });
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Hello", bodyHtml: "<p>Hi</p>" });
    await sendTestToSelf(u.adminA, d.id, "admin@test.dev");
    await sendTestToSelf(u.adminA, d.id, "admin@test.dev", { prefix: false });
    expect(sent.map((s) => s.subject)).toEqual(["[TEST] Hello", "Hello"]);
  });

  it("'now' sends straight away even outside the window and over the cap", async () => {
    await prisma.setting.upsert({ where: { key: "enforceRecipientHours" }, create: { key: "enforceRecipientHours", value: "true" }, update: { value: "true" } });
    const h = new Date().getUTCHours();
    // a window that is closed right now
    const startH = h < 20 ? h + 2 : 1;
    await mailbox({ timezone: "UTC", windowStart: `${String(startH).padStart(2, "0")}:00`, windowEnd: `${String(startH + 1).padStart(2, "0")}:00`, dailyCap: 1 });
    const r = await createLead(u.adminA, { company: { name: "G", domain: "g.example" }, contact: { firstName: "Gil", email: "gil@g.example", emailStatus: "valid" } });
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Test", bodyHtml: "<p>Hi</p>" });
    const a = await approveDraft(u.adminA, d.id, { mode: "now" });
    expect(a.scheduledAt!.getTime()).toBeLessThanOrEqual(Date.now());
    const res = await dispatchDue({ now: new Date(Date.now() + 1000) });
    expect(res[0]!.outcome).toBe("sent");
  });
});

describe("renderer", () => {
  it("keeps the author's button styles and colours plain links", () => {
    const r = renderEmail({
      subject: "s", mode: "rich", isCold: false, contact: { id: "c1", firstName: "A" } as never, mailbox: null,
      settings: { businessName: "X", businessAddress: "", unsubscribeText: "", unsubscribeMailto: "", publicBaseUrl: "https://x", defaultTimezone: "UTC" } as never,
      bodyHtml: '<p><a href="https://a.example" style="background:#111;color:#ffffff;padding:8px 14px">Book a call</a> or <a href="https://b.example">read more</a></p>',
    });
    expect(r.innerHtml).toContain('<a href="https://a.example" style="background:#111;color:#ffffff;padding:8px 14px">');
    expect(r.innerHtml).toContain('<a style="color:#1a56db;" href="https://b.example">');
  });

  it("moves <style> CSS onto the elements, keeps tables and spans, and puts media queries in the head", () => {
    const r = renderEmail({
      subject: "s", mode: "rich", isCold: false, contact: { id: "c1", firstName: "A" } as never, mailbox: null,
      settings: { businessName: "X", businessAddress: "", unsubscribeText: "", unsubscribeMailto: "", publicBaseUrl: "https://x", defaultTimezone: "UTC" } as never,
      bodyHtml:
        '<style>.btn{background:#0f766e;color:#fff;padding:12px 20px;border-radius:6px} @media (max-width:600px){.btn{display:block}}</style>' +
        '<p>Hi {{first_name}},</p><a class="btn" href="https://c.example">Book</a>' +
        '<table role="presentation"><tr><td style="background:#2563eb"><a href="https://d.example" style="color:#ffffff">Go</a></td></tr></table><span style="color:#16a34a">ok</span>',
    });
    expect(r.innerHtml).not.toContain("<style");
    expect(r.innerHtml).toMatch(/<a class="btn" href="https:\/\/c.example" style="[^"]*background: #0f766e[^"]*color: #fff/);
    expect(r.innerHtml).not.toMatch(/color:#1a56db;" class="btn"/);
    expect(r.innerHtml).toContain('<td style="background:#2563eb"><a href="https://d.example" style="color:#ffffff">Go</a></td>');
    expect(r.innerHtml).toContain('<span style="color:#16a34a">ok</span>');
    expect(r.html).toMatch(/<head>.*@media \(max-width:600px\).*<\/head>/s);
    expect(r.text).toContain("Hi A,");
  });
});

describe("OAuth for the MCP server", () => {
  it("registers, authorizes with PKCE, issues tokens that act as Claude, and rotates refresh tokens", async () => {
    const reg = await registerClient({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
    const verifier = "v".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const q = { client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: challenge, code_challenge_method: "S256" };
    expect((await validateAuthorizeRequest(q)).error).toBeNull();
    await expect(createAuthorizationCode(u.memberA, q)).rejects.toThrow(/admin/);
    const code = await createAuthorizationCode(u.adminA, q);
    await expect(exchangeToken({ grant_type: "authorization_code", client_id: reg.client_id, code, code_verifier: "wrong".repeat(10) })).rejects.toThrow(/PKCE/);
    const code2 = await createAuthorizationCode(u.adminA, q);
    const t = await exchangeToken({ grant_type: "authorization_code", client_id: reg.client_id, code: code2, code_verifier: verifier, redirect_uri: q.redirect_uri });
    const actor = await actorFromApiKey(t.access_token);
    expect(actor).toMatchObject({ type: "claude", role: "claude" });
    // codes are single-use
    await expect(exchangeToken({ grant_type: "authorization_code", client_id: reg.client_id, code: code2, code_verifier: verifier })).rejects.toThrow();
    const t2 = await exchangeToken({ grant_type: "refresh_token", client_id: reg.client_id, refresh_token: t.refresh_token });
    expect(t2.access_token).not.toBe(t.access_token);
    await expect(exchangeToken({ grant_type: "refresh_token", client_id: reg.client_id, refresh_token: t.refresh_token })).rejects.toThrow();
    // revoking the key in Settings cuts the tokens off
    await prisma.apiKey.updateMany({ data: { revokedAt: new Date() } });
    expect(await actorFromApiKey(t2.access_token)).toBeNull();
  });

  it("refuses unregistered redirect addresses", async () => {
    const reg = await registerClient({ redirect_uris: ["https://claude.ai/cb"] });
    await expect(validateAuthorizeRequest({ client_id: reg.client_id, redirect_uri: "https://evil.example/cb", response_type: "code", code_challenge: "x", code_challenge_method: "S256" })).rejects.toThrow(/redirect/);
    await expect(registerClient({ redirect_uris: ["http://evil.example/cb"] })).rejects.toThrow();
  });
});

describe("fit scores", () => {
  it("Claude sets fit scores in bulk by id or domain, and can find unscored companies", async () => {
    const a = await createLead(u.adminA, { company: { name: "Alpha", domain: "alpha.example" } });
    await createLead(u.adminA, { company: { name: "Beta", domain: "beta.example" } });
    await createLead(u.adminA, { company: { name: "Gamma", domain: "gamma.example" } });
    expect((await listCompanies(u.claudeA, { unscored: true } as never)).total).toBe(3);

    const r = await setFitScores(u.claudeA, [
      { companyId: a.company.id, fitScore: 82, reason: "WordPress agency, 12 people" },
      { domain: "https://www.beta.example/", fitScore: 40 },
      { domain: "nope.example", fitScore: 50 },
    ]);
    expect(r).toEqual({ updated: 2, unchanged: 0, notFound: ["nope.example"] });
    expect((await listCompanies(u.claudeA, { unscored: true } as never)).total).toBe(1);
    const list = await listCompanies(u.claudeA, {} as never);
    expect(list.items.map((c) => c.name)).toEqual(["Alpha", "Beta", "Gamma"]);
    const log = await prisma.activityLog.findFirst({ where: { entityId: a.company.id, action: "update" } });
    expect(JSON.stringify(log)).toContain("WordPress agency");
    expect((await setFitScores(u.claudeA, [{ companyId: a.company.id, fitScore: 82 }])).unchanged).toBe(1);
    await expect(setFitScores(u.claudeA, [{ fitScore: 10 }])).rejects.toThrow();
  });
});
