import type { DealStage } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { dealInput, dealUpdate, STAGES } from "../validation";
import { requestApproval } from "./approvals";

export async function listDeals(actor: Actor, opts: { companyId?: string; stage?: DealStage } = {}) {
  requireScope(actor, "read");
  return prisma.deal.findMany({
    where: { deletedAt: null, company: { deletedAt: null }, companyId: opts.companyId, stage: opts.stage },
    orderBy: [{ position: "asc" }, { updatedAt: "desc" }],
    include: {
      company: {
        select: {
          id: true, name: true, domain: true, segment: true, country: true, fitScore: true,
          contacts: { where: { deletedAt: null }, take: 1, select: { id: true, firstName: true, lastName: true, email: true } },
        },
      },
      _count: { select: { tasks: { where: { done: false, deletedAt: null } } } },
    },
  });
}

export async function pipeline(actor: Actor) {
  const deals = await listDeals(actor);
  return STAGES.map((stage) => ({ stage, deals: deals.filter((d) => d.stage === stage) }));
}

export async function getDeal(actor: Actor, id: string) {
  requireScope(actor, "read");
  const d = await prisma.deal.findFirst({
    where: { id, deletedAt: null },
    include: {
      company: true,
      notes: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
      tasks: { where: { deletedAt: null }, orderBy: [{ done: "asc" }, { dueAt: "asc" }] },
    },
  });
  if (!d) notFound("Deal");
  return d;
}

export async function createDeal(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = dealInput.parse(input);
  const co = await prisma.company.findFirst({ where: { id: data.companyId, deletedAt: null } });
  if (!co) notFound("Company");
  return prisma.$transaction(async (tx) => {
    const deal = await tx.deal.create({ data });
    await logActivity(tx, actor, "create", "deal", deal.id, null, deal);
    return deal;
  });
}

export async function updateDeal(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const data = dealUpdate.parse(input);
  const before = await prisma.deal.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Deal");
  return prisma.$transaction(async (tx) => {
    const after = await tx.deal.update({ where: { id }, data });
    await logActivity(tx, actor, before.stage !== after.stage ? "move_stage" : "update", "deal", id, before, after);
    return after;
  });
}

/** Move a deal to a stage (and optionally a position within the column). */
export async function moveDealStage(actor: Actor, id: string, stage: string, position?: number) {
  requireScope(actor, "write");
  if (!(STAGES as readonly string[]).includes(stage)) throw new AppError("bad_request", `Unknown stage '${stage}'. Use one of: ${STAGES.join(", ")}`);
  const before = await prisma.deal.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Deal");
  return prisma.$transaction(async (tx) => {
    const after = await tx.deal.update({
      where: { id },
      data: { stage: stage as DealStage, ...(position !== undefined ? { position } : {}) },
    });
    if (before.stage !== after.stage) {
      await logActivity(tx, actor, "move_stage", "deal", id, { stage: before.stage }, { stage: after.stage });
    }
    return after;
  });
}

export async function deleteDeal(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.deal.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Deal");
  if (actor.role !== "admin" || actor.type !== "user") {
    const approval = await requestApproval(actor, "delete_records", { entity: "deal", ids: [id] });
    return { pendingApproval: true as const, approvalId: approval.id };
  }
  await softDeleteDeals(actor, [id]);
  return { pendingApproval: false as const, deleted: 1 };
}

export async function softDeleteDeals(actor: Actor, ids: string[]) {
  return prisma.$transaction(async (tx) => {
    for (const id of ids) {
      const before = await tx.deal.findFirst({ where: { id, deletedAt: null } });
      if (!before) continue;
      await tx.deal.update({ where: { id }, data: { deletedAt: new Date() } });
      await logActivity(tx, actor, "delete", "deal", id, before, null);
    }
  });
}
