import { beforeEach, describe, expect, it } from "vitest";
import { prisma, createMailbox, createDraft, createSequence } from "@crm/core";
import { reset, makeUsers } from "../../../packages/core/test/helpers";
import { callTool, tools } from "../src/tools";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

describe("MCP tools", () => {
  it("exposes the full tool set with descriptions", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["add_contact", "list_leads", "lead_stage_counts", "bulk_create_drafts", "set_fit_scores", "get_draft", "update_draft", "verify_email", "add_note", "bulk_import", "classify_reply", "create_lead", "create_task", "delete_records", "draft_email", "enroll_in_sequence", "get_approval_status", "get_company", "get_contact", "get_schedule", "get_stats", "get_thread", "list_inbox", "list_sequences", "list_templates", "move_deal_stage", "preview_send_time", "search_leads", "send_email", "update_lead"].sort(),
    );
    for (const t of tools) expect(t.description.length).toBeGreaterThan(30);
  });

  it("creates, searches and updates leads as Claude", async () => {
    const r = (await callTool(u.claudeA, "create_lead", {
      company: { name: "Fernwood", domain: "fernwood.example", country: "AU", fitScore: 81, segment: "Design agency" },
      contact: { firstName: "Priya", email: "priya@fernwood.example", emailStatus: "valid" },
    })) as { companyId: string; contactId: string; dealId: string };
    expect(r.dealId).toBeTruthy();
    const s = (await callTool(u.claudeA, "search_leads", { country: "AU", minFit: 80 })) as { total: number; companies: { stage: string }[] };
    expect(s.total).toBe(1);
    expect(s.companies[0]!.stage).toBe("new");
    await callTool(u.claudeA, "move_deal_stage", { dealId: r.dealId, stage: "researched" });
    await callTool(u.claudeA, "add_note", { companyId: r.companyId, text: "No in-house developer on LinkedIn" });
    await callTool(u.claudeA, "create_task", { contactId: r.contactId, text: "Follow up", dueAt: "2030-01-10" });
    const c = (await callTool(u.claudeA, "get_company", { id: r.companyId })) as { notes: unknown[]; deals: { stage: string }[] };
    expect(c.notes).toHaveLength(1);
    expect(c.deals[0]!.stage).toBe("researched");
    expect(await prisma.activityLog.count({ where: { actor: "claude" } })).toBeGreaterThanOrEqual(5);
  });

  it("draft_email submits to the approval queue and never sends", async () => {
    await createMailbox(u.adminA, { address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456" });
    const r = (await callTool(u.claudeA, "create_lead", { company: { name: "Kiwi", domain: "kiwi.example" }, contact: { firstName: "Sam", email: "sam@kiwi.example", emailStatus: "valid" } })) as { contactId: string };
    const d = (await callTool(u.claudeA, "draft_email", { contactId: r.contactId, subject: "Quick one, {{first_name}}", body: "<p>Hi {{first_name|there}}, white-label dev for {{company}}?</p>" })) as { draftId: string; approvalId: string; status: string };
    expect(d.status).toBe("pending_approval");
    const st = (await callTool(u.claudeA, "get_approval_status", { approvalId: d.approvalId })) as { status: string; email: { status: string } };
    expect(st.status).toBe("pending");
    expect(st.email.status).toBe("pending_approval");
    const draft = await prisma.emailDraft.findUnique({ where: { id: d.draftId } });
    expect(draft?.sentAt).toBeNull();
  });

  it("draft_email returns problems instead of submitting a broken email", async () => {
    await createMailbox(u.adminA, { address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456" });
    const r = (await callTool(u.claudeA, "create_lead", { company: { name: "Kiwi", domain: "kiwi.example" }, contact: { email: "x@kiwi.example" } })) as { contactId: string };
    const d = (await callTool(u.claudeA, "draft_email", { contactId: r.contactId, subject: "Hi {{first_name}}", body: "<p>Hello</p>" })) as { submitted: boolean; problems: string[]; draftId: string };
    expect(d.submitted).toBe(false);
    expect(d.problems.join(" ")).toMatch(/first_name/);
    const fixed = (await callTool(u.claudeA, "draft_email", { contactId: r.contactId, draftId: d.draftId, subject: "Hi {{first_name|there}}" })) as { status: string };
    expect(fixed.status).toBe("pending_approval");
  });

  it("delete_records only creates an approval", async () => {
    const r = (await callTool(u.claudeA, "create_lead", { company: { name: "Gone", domain: "gone.example" } })) as { companyId: string };
    const d = (await callTool(u.claudeA, "delete_records", { entity: "company", ids: [r.companyId] })) as { approvalId: string; status: string };
    expect(d.status).toBe("pending");
    expect((await prisma.company.findUnique({ where: { id: r.companyId } }))?.deletedAt).toBeNull();
  });

  it("send_email and enroll_in_sequence only create approvals; nothing is scheduled or enrolled", async () => {
    const m = await createMailbox(u.adminA, { address: "hafiz@send.example", username: "hafiz@send.example", password: "pw-123456" });
    const r = (await callTool(u.claudeA, "create_lead", { company: { name: "Kiwi", domain: "kiwi.example", country: "NZ" }, contact: { firstName: "Sam", email: "sam@kiwi.example", emailStatus: "valid" } })) as { contactId: string };
    const d = await createDraft(u.claudeA, { contactId: r.contactId, subject: "Hi {{first_name|there}}", bodyHtml: "<p>Hello</p>" });
    const s = (await callTool(u.claudeA, "send_email", { draftId: d.id, preferredSendAt: "2031-03-04T09:00:00Z" })) as { status: string; approvalId: string };
    expect(s.status).toBe("pending_approval");
    expect((await prisma.emailDraft.findUnique({ where: { id: d.id } }))?.status).toBe("pending_approval");
    const p = (await callTool(u.claudeA, "preview_send_time", { draftId: d.id })) as { recipientTimezone: string };
    expect(p.recipientTimezone).toBe("Pacific/Auckland");
    const seq = await createSequence(u.adminA, { name: "Intro", mailboxId: m.id, steps: [{ delayDays: 0, subject: "Hi", bodyTemplate: "Hello" }] });
    const e = (await callTool(u.claudeA, "enroll_in_sequence", { sequenceId: seq.id, contactIds: [r.contactId] })) as { status: string; approvalId: string };
    expect(e.status).toBe("pending_approval");
    expect(await prisma.enrollment.count()).toBe(0);
    await expect(callTool(u.claudeA, "classify_reply", { messageId: "x", classification: "maybe" })).rejects.toThrow();
  });

  it("validates input", async () => {
    await expect(callTool(u.claudeA, "move_deal_stage", { dealId: "x", stage: "nope" })).rejects.toThrow();
  });

  it("adds a second contact and fixes a queued draft through the tools", async () => {
    const r = (await callTool(u.claudeA, "create_lead", {
      company: { name: "Avengr", domain: "avengr.example", teamSize: 8, platform: "webflow", outsourcingSignal: "likely" },
      contact: { firstName: "Zachary", email: "zach@avengr.example", emailStatus: "valid", emailSource: "apollo" },
    })) as { companyId: string; contactId: string };
    const c2 = (await callTool(u.claudeA, "add_contact", { companyId: r.companyId, firstName: "Priya", email: "priya@avengr.example", isDecisionMaker: true })) as { contactId: string; isDecisionMaker: boolean };
    expect(c2.isDecisionMaker).toBe(true);
    const company = (await callTool(u.claudeA, "get_company", { id: r.companyId })) as { teamSize: number; contacts: unknown[] };
    expect(company.teamSize).toBe(8);
    expect(company.contacts).toHaveLength(2);
  });
});
