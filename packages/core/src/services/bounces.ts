import type { Tx } from "../db";
import type { Actor } from "../actor";
import { logActivity } from "../activity";
import { stopContactEnrollments } from "./sequences";

const UNSENT = ["draft", "pending_approval", "approved", "scheduled"] as const;

/**
 * Stop all mail to a contact whose address is dead: mark it, end its
 * sequences and cancel every unsent email to it. Safe to call twice.
 */
export async function markContactUndeliverable(tx: Tx, actor: Actor, contactId: string, opts: { status?: "bounced" | "invalid"; reason: string }) {
  const status = opts.status ?? "bounced";
  const before = await tx.contact.findUnique({ where: { id: contactId }, select: { emailStatus: true } });
  if (!before) return;
  if (before.emailStatus !== status) await tx.contact.update({ where: { id: contactId }, data: { emailStatus: status } });
  const stopped = await stopContactEnrollments(tx, contactId, "bounced", opts.reason);
  const open = await tx.emailDraft.findMany({ where: { contactId, deletedAt: null, status: { in: [...UNSENT] } }, select: { id: true } });
  const cancelled = await tx.emailDraft.updateMany({
    where: { id: { in: open.map((d) => d.id) } },
    data: { status: "rejected", rejectionComment: opts.reason, scheduledAt: null },
  });
  for (const d of open) {
    await tx.approval.updateMany({
      where: { action: "send_email", status: "pending", payload: { path: ["draftId"], equals: d.id } },
      data: { status: "rejected", comment: opts.reason, decidedAt: new Date() },
    });
  }
  await logActivity(tx, actor, status === "bounced" ? "bounce" : "invalid_email", "contact", contactId, { emailStatus: before.emailStatus }, {
    emailStatus: status,
    reason: opts.reason,
    sequencesStopped: stopped,
    emailsCancelled: cancelled.count,
  });
}
