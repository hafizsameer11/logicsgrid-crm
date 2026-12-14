import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { z } from "zod";
import { companyInput, companyUpdate, leadSearch, normalizeDomain, type LeadSearch } from "../validation";
import { requestApproval } from "./approvals";
import { advanceCompanyDeals } from "./deal-flow";

export async function listCompanies(actor: Actor, params: LeadSearch) {
  requireScope(actor, "read");
  const p = leadSearch.parse(params);
  const where: Prisma.CompanyWhereInput = { deletedAt: null };
  if (p.q) {
    where.OR = [
      { name: { contains: p.q, mode: "insensitive" } },
      { domain: { contains: p.q, mode: "insensitive" } },
      { contacts: { some: { deletedAt: null, email: { contains: p.q, mode: "insensitive" } } } },
    ];
  }
  if (p.segment) where.segment = { equals: p.segment, mode: "insensitive" };
  if (p.country) where.country = { equals: p.country, mode: "insensitive" };
  if (p.minFit !== undefined) where.fitScore = { gte: p.minFit };
  if (p.unscored) where.fitScore = null;
  if (p.tag) where.tags = { has: p.tag };
  if (p.stage) where.deals = { some: { deletedAt: null, stage: p.stage } };
  if (p.researchStatus) where.researchStatus = p.researchStatus;
  if (p.outsourcingSignal) where.outsourcingSignal = p.outsourcingSignal;
  if (p.platform) where.platform = { equals: p.platform, mode: "insensitive" };
  if (p.competitors === "exclude") where.isCompetitor = false;
  if (p.competitors === "only") where.isCompetitor = true;
  if (p.emailStatus) where.contacts = { some: { deletedAt: null, emailStatus: p.emailStatus } };

  const [items, total] = await Promise.all([
    prisma.company.findMany({
      where,
      orderBy: [{ fitScore: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
      take: p.limit,
      skip: p.offset,
      include: {
        deals: { where: { deletedAt: null }, select: { id: true, stage: true }, orderBy: { updatedAt: "desc" } },
        _count: { select: { contacts: { where: { deletedAt: null } } } },
      },
    }),
    prisma.company.count({ where }),
  ]);
  return { total, items };
}

export async function getCompany(actor: Actor, id: string) {
  requireScope(actor, "read");
  const c = await prisma.company.findFirst({
    where: { id, deletedAt: null },
    include: {
      contacts: { where: { deletedAt: null }, orderBy: { createdAt: "asc" } },
      deals: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
      notes: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
      tasks: { where: { deletedAt: null }, orderBy: [{ done: "asc" }, { dueAt: "asc" }] },
    },
  });
  if (!c) notFound("Company");
  return c;
}

export async function findCompanyByDomain(domain: string) {
  return prisma.company.findUnique({ where: { domain } });
}

/** Research marked done without a date gets today's date. */
export function withResearchDate<T extends { researchStatus?: string; researchedAt?: Date | null }>(data: T, before?: { researchStatus: string } | null): T {
  if (data.researchStatus === "done" && before?.researchStatus !== "done" && data.researchedAt === undefined) return { ...data, researchedAt: new Date() };
  return data;
}

export async function createCompany(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = withResearchDate(companyInput.parse(input));
  const existing = data.domain ? await prisma.company.findUnique({ where: { domain: data.domain } }) : null;
  if (existing && !existing.deletedAt) {
    throw new AppError("conflict", `A company with domain ${data.domain} already exists`, { id: existing.id });
  }
  return prisma.$transaction(async (tx) => {
    let company;
    if (existing) {
      // revive a soft-deleted company rather than failing the unique constraint
      company = await tx.company.update({ where: { id: existing.id }, data: { ...data, deletedAt: null } });
    } else {
      company = await tx.company.create({ data });
    }
    await logActivity(tx, actor, "create", "company", company.id, null, company);
    return company;
  });
}

export async function updateCompany(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const parsed = companyUpdate.parse(input);
  const before = await prisma.company.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Company");
  const data = withResearchDate(parsed, before);
  if (data.domain && data.domain !== before.domain) {
    const clash = await prisma.company.findUnique({ where: { domain: data.domain } });
    if (clash) throw new AppError("conflict", `A company with domain ${data.domain} already exists`, { id: clash.id });
  }
  return prisma.$transaction(async (tx) => {
    const after = await tx.company.update({ where: { id }, data });
    await logActivity(tx, actor, "update", "company", id, before, after);
    if (after.researchStatus === "done" && before.researchStatus !== "done") {
      await advanceCompanyDeals(tx, id, "researched", ["new"], "Research marked done");
    }
    return after;
  });
}

const fitScoreItems = z
  .array(
    z
      .object({
        companyId: z.string().optional(),
        domain: z.string().optional(),
        fitScore: z.coerce.number().int().min(0).max(100).nullable(),
        reason: z.string().max(500).optional(),
      })
      .refine((i) => i.companyId || i.domain, "Give companyId or domain"),
  )
  .min(1)
  .max(500);

/**
 * Set fit scores on many companies at once (by id or domain). Each change is logged,
 * with the reason when given. Unknown companies are reported, not fatal.
 */
export async function setFitScores(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const items = fitScoreItems.parse(input);
  const result = { updated: 0, unchanged: 0, notFound: [] as string[] };
  for (const item of items) {
    const domain = item.domain ? normalizeDomain(item.domain) : undefined;
    const before = await prisma.company.findFirst({
      where: { deletedAt: null, ...(item.companyId ? { id: item.companyId } : { domain }) },
    });
    if (!before) {
      result.notFound.push(item.companyId ?? item.domain!);
      continue;
    }
    if (before.fitScore === item.fitScore) {
      result.unchanged++;
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const after = await tx.company.update({ where: { id: before.id }, data: { fitScore: item.fitScore } });
      await logActivity(tx, actor, "update", "company", before.id, { fitScore: before.fitScore }, { fitScore: after.fitScore, ...(item.reason ? { reason: item.reason } : {}) });
    });
    result.updated++;
  }
  return result;
}

/** Admins delete (soft) directly; Claude and members get an approval request instead. */
export async function deleteCompany(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.company.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Company");
  if (actor.role !== "admin" || actor.type !== "user") {
    const approval = await requestApproval(actor, "delete_records", { entity: "company", ids: [id] });
    return { pendingApproval: true as const, approvalId: approval.id };
  }
  await softDeleteCompanies(actor, [id]);
  return { pendingApproval: false as const, deleted: 1 };
}

export async function softDeleteCompanies(actor: Actor, ids: string[]) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    for (const id of ids) {
      const before = await tx.company.findFirst({ where: { id, deletedAt: null } });
      if (!before) continue;
      await tx.company.update({ where: { id }, data: { deletedAt: now } });
      await tx.deal.updateMany({ where: { companyId: id, deletedAt: null }, data: { deletedAt: now } });
      await logActivity(tx, actor, "delete", "company", id, before, null);
    }
  });
}

export async function distinctValues(actor: Actor) {
  requireScope(actor, "read");
  const [segments, countries] = await Promise.all([
    prisma.company.findMany({ where: { deletedAt: null, segment: { not: null } }, distinct: ["segment"], select: { segment: true } }),
    prisma.company.findMany({ where: { deletedAt: null, country: { not: null } }, distinct: ["country"], select: { country: true } }),
  ]);
  return {
    segments: segments.map((s) => s.segment!).sort(),
    countries: countries.map((c) => c.country!).sort(),
  };
}
