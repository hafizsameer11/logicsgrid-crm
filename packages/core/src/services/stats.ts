import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { STAGES } from "../validation";

export async function getStats(actor: Actor) {
  requireScope(actor, "read");
  const [companies, contacts, byStage, bySegment, openTasks, overdueTasks, drafts, pendingApprovals, emailStatus] = await Promise.all([
    prisma.company.count({ where: { deletedAt: null } }),
    prisma.contact.count({ where: { deletedAt: null } }),
    prisma.deal.groupBy({ by: ["stage"], where: { deletedAt: null }, _count: true, _sum: { value: true } }),
    prisma.company.groupBy({ by: ["segment"], where: { deletedAt: null }, _count: true }),
    prisma.task.count({ where: { deletedAt: null, done: false } }),
    prisma.task.count({ where: { deletedAt: null, done: false, dueAt: { lt: new Date() } } }),
    prisma.emailDraft.groupBy({ by: ["status"], where: { deletedAt: null }, _count: true }),
    prisma.approval.count({ where: { status: "pending" } }),
    prisma.contact.groupBy({ by: ["emailStatus"], where: { deletedAt: null }, _count: true }),
  ]);
  return {
    companies,
    contacts,
    pipeline: STAGES.map((s) => {
      const row = byStage.find((r) => r.stage === s);
      return { stage: s, deals: row?._count ?? 0, value: row?._sum.value ?? 0 };
    }),
    segments: bySegment.map((r) => ({ segment: r.segment ?? "(none)", companies: r._count })).sort((a, b) => b.companies - a.companies),
    tasks: { open: openTasks, overdue: overdueTasks },
    emails: Object.fromEntries(drafts.map((d) => [d.status, d._count])),
    emailStatus: Object.fromEntries(emailStatus.map((d) => [d.emailStatus, d._count])),
    pendingApprovals,
  };
}

export async function listActivity(
  actor: Actor,
  opts: { actor?: "user" | "claude"; entity?: string; entityId?: string; limit?: number; cursor?: string } = {},
) {
  requireScope(actor, "read");
  const where: Prisma.ActivityLogWhereInput = {};
  if (opts.actor) where.actor = opts.actor;
  if (opts.entity) where.entity = opts.entity;
  if (opts.entityId) where.entityId = opts.entityId;
  const limit = Math.min(opts.limit ?? 100, 500);
  const items = await prisma.activityLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  const nextCursor = items.length > limit ? items[limit - 1]!.id : null;
  return { items: items.slice(0, limit), nextCursor };
}

/** Outreach numbers for the overview: sends, replies, queue, by mailbox and segment. */
export async function outreachStats(actor: Actor) {
  requireScope(actor, "read");
  const now = Date.now();
  const dayAgo = new Date(now - 86_400_000);
  const weekAgo = new Date(now - 7 * 86_400_000);
  const [sent24, sent7, replies7, bounces7, scheduled, failed, byClass, sentBySegment, repliesBySegment] = await Promise.all([
    prisma.emailDraft.count({ where: { status: "sent", sentAt: { gte: dayAgo } } }),
    prisma.emailDraft.count({ where: { status: "sent", sentAt: { gte: weekAgo } } }),
    prisma.message.count({ where: { direction: "inbound", isBounce: false, classification: { not: "out_of_office" }, createdAt: { gte: weekAgo } } }),
    prisma.message.count({ where: { direction: "inbound", isBounce: true, createdAt: { gte: weekAgo } } }),
    prisma.emailDraft.count({ where: { status: { in: ["scheduled", "sending"] }, deletedAt: null } }),
    prisma.emailDraft.count({ where: { status: "failed", deletedAt: null } }),
    prisma.message.groupBy({ by: ["classification"], where: { direction: "inbound", createdAt: { gte: weekAgo } }, _count: true }),
    prisma.$queryRaw<{ segment: string | null; n: bigint }[]>`
      SELECT c.segment, count(*) AS n FROM email_drafts d JOIN contacts p ON p.id = d.contact_id LEFT JOIN companies c ON c.id = p.company_id
      WHERE d.status = 'sent' AND d.sent_at >= ${new Date(now - 30 * 86_400_000)} GROUP BY c.segment`,
    prisma.$queryRaw<{ segment: string | null; n: bigint }[]>`
      SELECT c.segment, count(*) AS n FROM messages m JOIN contacts p ON p.id = m.contact_id LEFT JOIN companies c ON c.id = p.company_id
      WHERE m.direction = 'inbound' AND m.is_bounce = false AND m.created_at >= ${new Date(now - 30 * 86_400_000)} GROUP BY c.segment`,
  ]);
  const segments = new Map<string, { segment: string; sent: number; replies: number }>();
  for (const r of sentBySegment) segments.set(r.segment ?? "(none)", { segment: r.segment ?? "(none)", sent: Number(r.n), replies: 0 });
  for (const r of repliesBySegment) {
    const k = r.segment ?? "(none)";
    const s = segments.get(k) ?? { segment: k, sent: 0, replies: 0 };
    s.replies = Number(r.n);
    segments.set(k, s);
  }
  return {
    sent24,
    sent7,
    replies7,
    bounces7,
    replyRate7: sent7 ? replies7 / sent7 : null,
    scheduled,
    failed,
    replyClasses: Object.fromEntries(byClass.map((c) => [c.classification ?? "other", c._count])),
    segments: [...segments.values()].sort((a, b) => b.sent - a.sent),
  };
}
