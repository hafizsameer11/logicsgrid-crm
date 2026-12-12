import { dispatchDue, generateDueSteps, prisma, reconcileDealStages, syncAllMailboxes } from "@crm/core";

export const JOBS = {
  /** send what's due, every minute */
  "send-due": { every: 60_000, run: () => dispatchDue() },
  /** write the next sequence steps into the approval queue */
  "sequence-steps": { every: 5 * 60_000, run: () => generateDueSteps() },
  /** pull replies and bounces over IMAP */
  "imap-sync": { every: 5 * 60_000, run: () => syncAllMailboxes() },
  /** line deals up with what was sent and received (catches up mail that didn't move its deal) */
  "deal-stages": { every: 60 * 60_000, run: () => reconcileDealStages() },
  housekeeping: {
    every: 60 * 60_000,
    run: async () => {
      const { count } = await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      return { expiredSessionsRemoved: count };
    },
  },
} as const;

export type JobName = keyof typeof JOBS;

export function summarize(name: string, result: unknown) {
  if (Array.isArray(result)) {
    if (!result.length) return null;
    return `${name}: ${JSON.stringify(result).slice(0, 400)}`;
  }
  if (result && typeof result === "object" && "created" in result && (result as { created: number }).created === 0) return null;
  if (result && typeof result === "object" && "moved" in result && (result as { moved: number }).moved === 0) return null;
  return `${name}: ${JSON.stringify(result).slice(0, 400)}`;
}
