import type { DealStage } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { dealInput, dealUpdate, pageInput, STAGES, type Page, type PageInput } from "../validation";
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

export type Outreach = {
  lastSent: { subject: string; at: Date; to: string } | null;
  /** the next email due: a scheduled one, one waiting for approval, or a sequence step not written yet */
  next: { at: Date; kind: "scheduled" | "awaiting_approval" | "follow_up"; stepNo: number | null } | null;
  /** contacts whose address bounced or failed verification */
  badEmails: string[];
};

/** What has gone out to each company and what is coming next, for the pipeline cards. */
export async function outreachByCompany(companyIds: string[]): Promise<Map<string, Outreach>> {
  const out = new Map<string, Outreach>();
  if (!companyIds.length) return out;
  const who = (c: { firstName: string | null; lastName: string | null; email: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "contact";
  const [sent, upcoming, steps, bad] = await Promise.all([
    prisma.message.findMany({
      where: { direction: "outbound", contact: { companyId: { in: companyIds } } },
      orderBy: { sentAt: "desc" },
      select: { subject: true, sentAt: true, createdAt: true, contact: { select: { companyId: true, firstName: true, lastName: true, email: true } } },
    }),
    prisma.emailDraft.findMany({
      where: { deletedAt: null, status: { in: ["scheduled", "pending_approval"] }, contact: { companyId: { in: companyIds } } },
      orderBy: { scheduledAt: "asc" },
      select: { status: true, scheduledAt: true, updatedAt: true, stepNo: true, contact: { select: { companyId: true } } },
    }),
    prisma.enrollment.findMany({
      where: { status: "active", nextSendAt: { not: null }, contact: { companyId: { in: companyIds } } },
      orderBy: { nextSendAt: "asc" },
      select: { nextSendAt: true, currentStep: true, contact: { select: { companyId: true } } },
    }),
    prisma.contact.findMany({
      where: { deletedAt: null, companyId: { in: companyIds }, emailStatus: { in: ["bounced", "invalid"] } },
      select: { companyId: true, firstName: true, lastName: true, email: true },
    }),
  ]);
  const get = (id: string) => {
    let o = out.get(id);
    if (!o) out.set(id, (o = { lastSent: null, next: null, badEmails: [] }));
    return o;
  };
  for (const m of sent) {
    const o = get(m.contact!.companyId!);
    if (!o.lastSent) o.lastSent = { subject: m.subject ?? "", at: m.sentAt ?? m.createdAt, to: who(m.contact!) };
  }
  for (const d of upcoming) {
    const o = get(d.contact.companyId!);
    const at = d.scheduledAt ?? d.updatedAt;
    if (!o.next || at < o.next.at) o.next = { at, kind: d.status === "scheduled" ? "scheduled" : "awaiting_approval", stepNo: d.stepNo };
  }
  for (const e of steps) {
    const o = get(e.contact.companyId!);
    if (!o.next || e.nextSendAt! < o.next.at) o.next = { at: e.nextSendAt!, kind: "follow_up", stepNo: e.currentStep };
  }
  for (const c of bad) get(c.companyId!).badEmails.push(who(c));
  return out;
}

export async function listDealsPage(actor: Actor, opts: { companyId?: string; stage?: DealStage } & PageInput = {}) {
  requireScope(actor, "read");
  const { limit, offset } = pageInput.parse(opts);
  const where = { deletedAt: null, company: { deletedAt: null }, companyId: opts.companyId, stage: opts.stage };
  const [items, total] = await Promise.all([
    prisma.deal.findMany({ where, orderBy: [{ position: "asc" }, { updatedAt: "desc" }, { id: "asc" }], take: limit, skip: offset, include: { company: { select: { id: true, name: true, domain: true } } } }),
    prisma.deal.count({ where }),
  ]);
  return { items, total, limit, offset } satisfies Page<(typeof items)[number]>;
}

export async function pipeline(actor: Actor) {
  const deals = await listDeals(actor);
  const outreach = await outreachByCompany([...new Set(deals.map((d) => d.companyId))]);
  const empty: Outreach = { lastSent: null, next: null, badEmails: [] };
  const withOutreach = deals.map((d) => ({ ...d, outreach: outreach.get(d.companyId) ?? empty }));
  return STAGES.map((stage) => ({ stage, deals: withOutreach.filter((d) => d.stage === stage) }));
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
export async function moveDealStage(actor: Actor, id: string, stage: string, position?: number, lostReason?: string | null) {
  requireScope(actor, "write");
  if (!(STAGES as readonly string[]).includes(stage)) throw new AppError("bad_request", `Unknown stage '${stage}'. Use one of: ${STAGES.join(", ")}`);
  const before = await prisma.deal.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Deal");
  return prisma.$transaction(async (tx) => {
    const after = await tx.deal.update({
      where: { id },
      data: {
        stage: stage as DealStage,
        ...(position !== undefined ? { position } : {}),
        // a reason only means something on a lost deal
        lostReason: stage === "lost" ? (lostReason ?? before.lostReason ?? null) : null,
      },
    });
    if (before.stage !== after.stage) {
      await logActivity(tx, actor, "move_stage", "deal", id, { stage: before.stage }, { stage: after.stage, ...(after.lostReason ? { lostReason: after.lostReason } : {}) });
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
