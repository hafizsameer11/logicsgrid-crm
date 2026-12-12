import type { DealStage } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { systemActor, type Actor } from "../actor";
import { logActivity } from "../activity";

const pipelineBot: Actor = { ...systemActor, name: "Pipeline automation" };

/**
 * Move a company's open deals forward because something happened (an email went out, a reply came in,
 * research finished). Only deals in `from` move, so a deal someone already moved further is left alone.
 * Every move is logged with the reason.
 */
export async function advanceCompanyDeals(
  tx: Tx,
  companyId: string | null | undefined,
  to: DealStage,
  from: DealStage[],
  reason: string,
  extra: { lostReason?: string } = {},
) {
  if (!companyId) return 0;
  const deals = await tx.deal.findMany({ where: { companyId, deletedAt: null, stage: { in: from } }, select: { id: true, stage: true } });
  for (const d of deals) {
    await tx.deal.update({ where: { id: d.id }, data: { stage: to, ...(extra.lostReason ? { lostReason: extra.lostReason } : {}) } });
    await logActivity(tx, pipelineBot, "move_stage", "deal", d.id, { stage: d.stage }, { stage: to, reason, ...extra });
  }
  return deals.length;
}

/**
 * Catch up deals with what already happened: companies with a sent email still in New/Researched move to
 * Contacted, and companies with a reply still before Replied move to Replied. Only mail newer than the
 * deal's last change counts, so a deal someone moved back by hand stays where they put it. Runs on worker
 * start and hourly. Never moves a deal backwards.
 */
export async function reconcileDealStages() {
  const contacted = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT d.id FROM deals d
    JOIN contacts c ON c.company_id = d.company_id
    JOIN messages m ON m.contact_id = c.id AND m.direction = 'outbound' AND m.created_at > d.updated_at
    WHERE d.deleted_at IS NULL AND d.stage IN ('new', 'researched')`;
  const replied = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT d.id FROM deals d
    JOIN contacts c ON c.company_id = d.company_id
    JOIN messages m ON m.contact_id = c.id AND m.direction = 'inbound' AND m.is_bounce = false AND m.created_at > d.updated_at
      AND COALESCE(m.classification, 'other') NOT IN ('out_of_office', 'bounce')
    WHERE d.deleted_at IS NULL AND d.stage IN ('new', 'researched', 'contacted')`;
  const repliedIds = new Set(replied.map((r) => r.id));
  let moved = 0;
  await prisma.$transaction(async (tx) => {
    for (const r of replied) {
      const d = await tx.deal.update({ where: { id: r.id }, data: { stage: "replied" }, select: { id: true } });
      await logActivity(tx, pipelineBot, "move_stage", "deal", d.id, null, { stage: "replied", reason: "A reply is on record" });
      moved++;
    }
    for (const r of contacted) {
      if (repliedIds.has(r.id)) continue;
      await tx.deal.update({ where: { id: r.id }, data: { stage: "contacted" } });
      await logActivity(tx, pipelineBot, "move_stage", "deal", r.id, null, { stage: "contacted", reason: "An email was sent" });
      moved++;
    }
  });
  return { moved };
}
