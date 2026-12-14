import type { ApprovalStatus, Prisma } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { pageInput, type Page, type PageInput } from "../validation";
import { softDeleteCompanies } from "./companies";
import { softDeleteContacts } from "./contacts";
import { softDeleteDeals } from "./deals";
import { approveDraft, rejectDraft } from "./emails";
import { enrollInput, enrollNow } from "./sequences";

export type ApprovalAction = "send_email" | "enroll_in_sequence" | "delete_records";

/** Record a request for something that needs an admin: sending, enrolling, deleting. Never acts. */
export async function requestApproval(actor: Actor, action: ApprovalAction, payload: Record<string, unknown>) {
  requireScope(actor, action === "send_email" ? "send" : "write");
  return prisma.$transaction(async (tx) => {
    const a = await tx.approval.create({
      data: {
        requestedBy: actor.type,
        requesterId: actor.id,
        requesterName: actor.name,
        action,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    await logActivity(tx, actor, "request_approval", "approval", a.id, null, { action, payload });
    return a;
  });
}

function approvalWhere(actor: Actor, status: ApprovalStatus | undefined) {
  const where: Prisma.ApprovalWhereInput = { status };
  if (actor.role !== "admin") Object.assign(where, { requestedBy: actor.type, requesterId: actor.id });
  return where;
}

export async function listApprovals(actor: Actor, status: ApprovalStatus | undefined = "pending") {
  requireScope(actor, "read");
  return prisma.approval.findMany({ where: approvalWhere(actor, status), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 500 });
}

export async function listApprovalsPage(actor: Actor, status: ApprovalStatus | undefined = "pending", page: PageInput = {}) {
  requireScope(actor, "read");
  const { limit, offset } = pageInput.parse(page);
  const where = approvalWhere(actor, status);
  const [items, total] = await Promise.all([
    prisma.approval.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit, skip: offset }),
    prisma.approval.count({ where }),
  ]);
  return { items, total, limit, offset } satisfies Page<(typeof items)[number]>;
}

export async function getApprovalStatus(actor: Actor, id: string) {
  requireScope(actor, "read");
  const a = await prisma.approval.findUnique({ where: { id } });
  if (!a) notFound("Approval");
  if (actor.role !== "admin" && !(a.requestedBy === actor.type && a.requesterId === actor.id)) throw new AppError("forbidden", "Not your request");
  let email = null;
  if (a.action === "send_email") {
    const draftId = (a.payload as { draftId?: string }).draftId;
    if (draftId) email = await prisma.emailDraft.findUnique({ where: { id: draftId }, select: { id: true, status: true, rejectionComment: true, scheduledAt: true } });
  }
  return { id: a.id, action: a.action, status: a.status, comment: a.comment, decidedAt: a.decidedAt, createdAt: a.createdAt, email };
}

/** Admin decision. Approving a delete performs the soft delete; approving an email delegates to the email lifecycle. */
export async function decideApproval(actor: Actor, id: string, decision: "approve" | "reject", comment?: string) {
  requireAdmin(actor, "decide approvals");
  const a = await prisma.approval.findUnique({ where: { id } });
  if (!a) notFound("Approval");
  if (a.status !== "pending") throw new AppError("rule_violation", `Already ${a.status}`);
  const payload = a.payload as Record<string, unknown>;

  if (a.action === "send_email") {
    const draftId = String(payload.draftId);
    if (decision === "approve") await approveDraft(actor, draftId, { comment, at: (payload.preferredAt as string | undefined) ?? null });
    else await rejectDraft(actor, draftId, comment || "Rejected");
    return prisma.approval.findUnique({ where: { id } });
  }

  let result: Prisma.InputJsonValue | undefined;
  if (decision === "approve") {
    if (a.action === "delete_records") {
      const ids = (payload.ids as string[]) ?? [];
      const entity = String(payload.entity);
      if (entity === "company") await softDeleteCompanies(actor, ids);
      else if (entity === "contact") await softDeleteContacts(actor, ids);
      else if (entity === "deal") await softDeleteDeals(actor, ids);
      else throw new AppError("bad_request", `Unknown entity ${entity}`);
      result = { deleted: ids.length, entity };
    } else if (a.action === "enroll_in_sequence") {
      const r = await enrollNow(actor, enrollInput.parse(payload));
      result = { enrolled: r.enrolled, skipped: r.skipped } as Prisma.InputJsonValue;
    }
  }
  return prisma.$transaction(async (tx) => {
    const after = await tx.approval.update({
      where: { id },
      data: { status: decision === "approve" ? "approved" : "rejected", decidedById: actor.id, decidedAt: new Date(), comment, result },
    });
    await logActivity(tx, actor, decision, "approval", id, { status: a.status }, { status: after.status, action: a.action });
    return after;
  });
}

/** Called by tools: request deletion of several records (always needs approval for non-admins). */
export async function requestDelete(actor: Actor, entity: "company" | "contact" | "deal", ids: string[]) {
  requireScope(actor, "write");
  if (!ids.length) throw new AppError("bad_request", "No ids given");
  return requestApproval(actor, "delete_records", { entity, ids });
}
