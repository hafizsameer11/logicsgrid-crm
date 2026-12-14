import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { contactInput, contactUpdate, leadSearch, type LeadSearch } from "../validation";
import { requestApproval } from "./approvals";
import { markContactUndeliverable } from "./bounces";

export function contactName(c: { firstName?: string | null; lastName?: string | null; email?: string | null }) {
  const n = [c.firstName, c.lastName].filter(Boolean).join(" ");
  return n || c.email || "Unnamed contact";
}

export async function listContacts(actor: Actor, params: LeadSearch) {
  requireScope(actor, "read");
  const p = leadSearch.parse(params);
  const where: Prisma.ContactWhereInput = { deletedAt: null };
  const company: Prisma.CompanyWhereInput = { deletedAt: null };
  if (p.q) {
    where.OR = [
      { firstName: { contains: p.q, mode: "insensitive" } },
      { lastName: { contains: p.q, mode: "insensitive" } },
      { email: { contains: p.q, mode: "insensitive" } },
      { company: { name: { contains: p.q, mode: "insensitive" } } },
    ];
  }
  if (p.emailStatus) where.emailStatus = p.emailStatus;
  if (p.segment) company.segment = { equals: p.segment, mode: "insensitive" };
  if (p.country) company.country = { equals: p.country, mode: "insensitive" };
  if (p.minFit !== undefined) company.fitScore = { gte: p.minFit };
  if (p.unscored) company.fitScore = null;
  if (p.tag) company.tags = { has: p.tag };
  if (p.stage) company.deals = { some: { deletedAt: null, stage: p.stage } };
  if (p.segment || p.country || p.minFit !== undefined || p.unscored || p.tag || p.stage) where.company = company;

  const [items, total] = await Promise.all([
    prisma.contact.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: p.limit,
      skip: p.offset,
      include: { company: { select: { id: true, name: true, domain: true, segment: true, country: true, fitScore: true } } },
    }),
    prisma.contact.count({ where }),
  ]);
  return { total, items };
}

export async function getContact(actor: Actor, id: string) {
  requireScope(actor, "read");
  const c = await prisma.contact.findFirst({
    where: { id, deletedAt: null },
    include: {
      company: { include: { deals: { where: { deletedAt: null } } } },
      notes: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
      tasks: { where: { deletedAt: null }, orderBy: [{ done: "asc" }, { dueAt: "asc" }] },
      emails: { where: { deletedAt: null }, orderBy: { updatedAt: "desc" }, select: { id: true, subject: true, status: true, authorName: true, updatedAt: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 50 },
    },
  });
  if (!c) notFound("Contact");
  return c;
}

async function assertEmailFree(email: string | null | undefined, exceptId?: string) {
  if (!email) return;
  const clash = await prisma.contact.findUnique({ where: { email } });
  if (clash && clash.id !== exceptId && !clash.deletedAt) {
    throw new AppError("conflict", `A contact with email ${email} already exists`, { id: clash.id });
  }
  return clash;
}

export async function createContact(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = contactInput.parse(input);
  if (data.companyId) {
    const co = await prisma.company.findFirst({ where: { id: data.companyId, deletedAt: null } });
    if (!co) notFound("Company");
  }
  const softDeleted = await assertEmailFree(data.email);
  return prisma.$transaction(async (tx) => {
    const contact = softDeleted
      ? await tx.contact.update({ where: { id: softDeleted.id }, data: { ...data, deletedAt: null } })
      : await tx.contact.create({ data });
    if (contact.isPrimary && contact.companyId) await tx.contact.updateMany({ where: { companyId: contact.companyId, id: { not: contact.id } }, data: { isPrimary: false } });
    await logActivity(tx, actor, "create", "contact", contact.id, null, contact);
    return contact;
  });
}

export async function updateContact(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const data = contactUpdate.parse(input);
  const before = await prisma.contact.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Contact");
  if (data.email && data.email !== before.email) {
    const clash = await prisma.contact.findUnique({ where: { email: data.email } });
    if (clash) throw new AppError("conflict", `A contact with email ${data.email} already exists`, { id: clash.id });
  }
  return prisma.$transaction(async (tx) => {
    // a new address hasn't been checked yet
    const emailChanged = data.email !== undefined && data.email !== before.email;
    const after = await tx.contact.update({
      where: { id },
      data: { ...data, ...(emailChanged && data.emailStatus === undefined ? { emailStatus: "unverified", emailCheckedAt: null, emailCheckNote: null } : {}) },
    });
    if (after.isPrimary && !before.isPrimary && after.companyId) {
      await tx.contact.updateMany({ where: { companyId: after.companyId, id: { not: id } }, data: { isPrimary: false } });
    }
    await logActivity(tx, actor, "update", "contact", id, before, after);
    // marking an address bounced or invalid stops everything still going to it
    if ((after.emailStatus === "bounced" || after.emailStatus === "invalid") && after.emailStatus !== before.emailStatus) {
      await markContactUndeliverable(tx, actor, id, { status: after.emailStatus, reason: `Marked ${after.emailStatus} by ${actor.name}` });
    }
    return after;
  });
}

export async function deleteContact(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.contact.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Contact");
  if (actor.role !== "admin" || actor.type !== "user") {
    const approval = await requestApproval(actor, "delete_records", { entity: "contact", ids: [id] });
    return { pendingApproval: true as const, approvalId: approval.id };
  }
  await softDeleteContacts(actor, [id]);
  return { pendingApproval: false as const, deleted: 1 };
}

export async function softDeleteContacts(actor: Actor, ids: string[]) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    for (const id of ids) {
      const before = await tx.contact.findFirst({ where: { id, deletedAt: null } });
      if (!before) continue;
      await tx.contact.update({ where: { id }, data: { deletedAt: now } });
      await logActivity(tx, actor, "delete", "contact", id, before, null);
    }
  });
}
