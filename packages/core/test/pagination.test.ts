import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { createDraft, listDraftsPage } from "../src/services/emails";
import { listCompanies } from "../src/services/companies";
import { listTasksPage, createTask } from "../src/services/work";
import { listApprovalsPage, requestApproval } from "../src/services/approvals";
import { listDealsPage } from "../src/services/deals";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

/** Walk every page and check each row turns up exactly once. */
async function walk<T extends { id: string }>(fetch: (offset: number) => Promise<{ items: T[]; total: number }>, size: number) {
  const seen: string[] = [];
  let total = 0;
  for (let offset = 0; ; offset += size) {
    const p = await fetch(offset);
    total = p.total;
    seen.push(...p.items.map((x) => x.id));
    if (p.items.length < size) break;
  }
  return { seen, total };
}

describe("list pagination", () => {
  it("emails: offset moves through the list, even when rows share a timestamp", async () => {
    const r = await createLead(u.adminA, { company: { name: "A", domain: "a.example" }, contact: { firstName: "Ann", email: "ann@a.example" } });
    for (let i = 0; i < 12; i++) await createDraft(u.adminA, { contactId: r.contact!.id, subject: `S${i}`, bodyHtml: "<p>x</p>" });
    // same updatedAt for all: the old query had no tie-break and ignored offset
    await prisma.emailDraft.updateMany({ data: { updatedAt: new Date("2026-12-01T10:00:00Z") } });
    const first = await listDraftsPage(u.adminA, { limit: 5, offset: 0 });
    const second = await listDraftsPage(u.adminA, { limit: 5, offset: 5 });
    expect(first.total).toBe(12);
    expect(second.offset).toBe(5);
    expect(second.items.map((x) => x.id)).not.toEqual(first.items.map((x) => x.id));
    const { seen } = await walk((offset) => listDraftsPage(u.adminA, { limit: 5, offset }), 5);
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
  });

  it("companies, tasks, approvals and deals page without repeats", async () => {
    for (let i = 0; i < 7; i++) {
      const r = await createLead(u.adminA, { company: { name: `Co ${i}`, domain: `co${i}.example` } });
      await createTask(u.adminA, { text: `t${i}`, companyId: r.company.id });
      await requestApproval(u.claudeA, "delete_records", { entity: "company", ids: [r.company.id] });
    }
    await prisma.company.updateMany({ data: { createdAt: new Date("2026-12-01T10:00:00Z") } });
    await prisma.task.updateMany({ data: { createdAt: new Date("2026-12-01T10:00:00Z") } });
    await prisma.approval.updateMany({ data: { createdAt: new Date("2026-12-01T10:00:00Z") } });

    const co = await walk(async (offset) => listCompanies(u.adminA, { limit: 3, offset } as never), 3);
    const tasks = await walk((offset) => listTasksPage(u.adminA, { limit: 3, offset }), 3);
    const appr = await walk((offset) => listApprovalsPage(u.adminA, "pending", { limit: 3, offset }), 3);
    const deals = await walk((offset) => listDealsPage(u.adminA, { limit: 3, offset }), 3);
    for (const r of [co, tasks, appr, deals]) {
      expect(r.total).toBe(7);
      expect(new Set(r.seen).size).toBe(7);
    }
  });

  it("rejects a bad page size", async () => {
    await expect(listDraftsPage(u.adminA, { limit: 0 })).rejects.toThrow();
  });
});
