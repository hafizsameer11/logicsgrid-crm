import type { Prisma } from "@prisma/client";
import { execute, join, queryRows, sql } from "../sql";
import { z } from "zod";
import { prisma } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { applyMerge, findMergeTokens, mergeContext } from "../email/merge";
import { localDateKey, startOfLocalDay } from "../email/timezone";
import { createDraft, submitDraft } from "./emails";
import { getLeadRow, leadQuery, listLeads, type LeadRow } from "./leads";
import { mailboxStats } from "./mailboxes";
import { getSettings } from "./settings";

/* ---------------- bulk actions on selected leads ---------------- */

const target = z.object({
  /** the selected companies */
  companyIds: z.array(z.string()).max(5000).optional(),
  /** or: every company matching this Leads query (up to 5,000) */
  query: z.record(z.unknown()).optional(),
});

export const leadBulkInput = z.discriminatedUnion("action", [
  target.extend({
    action: z.literal("create_drafts"),
    templateId: z.string(),
    mailboxId: z.string().nullish(),
    /** also put each new draft in the approval queue */
    submit: z.boolean().optional(),
    /** allow a company that was already emailed or has an email in progress */
    includeContacted: z.boolean().optional(),
  }),
  target.extend({ action: z.literal("submit") }),
  target.extend({ action: z.literal("add_tag"), tag: z.string().trim().min(1).max(60) }),
  target.extend({ action: z.literal("remove_tag"), tag: z.string().trim().min(1).max(60) }),
  target.extend({ action: z.literal("exclude"), reason: z.string().trim().min(1).max(300) }),
  target.extend({ action: z.literal("include") }),
  target.extend({ action: z.literal("set_fit"), fitScore: z.coerce.number().int().min(0).max(100) }),
  target.extend({ action: z.literal("export") }),
]);
export type LeadBulkInput = z.input<typeof leadBulkInput>;

/** Ids of every lead matching a query, in the list's order. */
async function idsForQuery(actor: Actor, query: Record<string, unknown>) {
  const ids: string[] = [];
  for (let offset = 0; offset < 5000; offset += 500) {
    const page = await listLeads(actor, { ...query, limit: 500, offset });
    ids.push(...page.items.map((x) => x.id));
    if (page.items.length < 500) break;
  }
  return ids;
}

async function resolveTargets(actor: Actor, t: { companyIds?: string[]; query?: Record<string, unknown> }) {
  const ids = t.companyIds?.length ? [...new Set(t.companyIds)] : t.query ? await idsForQuery(actor, t.query) : [];
  if (!ids.length) throw new AppError("bad_request", "Select at least one lead");
  const live = await prisma.company.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } });
  const ok = new Set(live.map((c) => c.id));
  return ids.filter((id) => ok.has(id));
}

type Skip = { companyId: string; company: string; reason: string };

function summarise(skipped: Skip[]) {
  const byReason: Record<string, number> = {};
  for (const s of skipped) byReason[s.reason] = (byReason[s.reason] ?? 0) + 1;
  return byReason;
}

const FIELD_NAME: Record<string, string> = { firstname: "first name", lastname: "last name", fullname: "full name", customline: "custom line" };
const IN_PROGRESS = new Set(["drafted", "awaiting_approval", "queued"]);
const CONTACTED = new Set(["emailed", "in_sequence", "replied", "interested"]);

export async function leadBulk(actor: Actor, input: unknown) {
  const a = leadBulkInput.parse(input);
  requireScope(actor, a.action === "export" ? "read" : "write");
  const ids = await resolveTargets(actor, a);

  switch (a.action) {
    case "create_drafts":
      return bulkCreateDrafts(actor, ids, a);
    case "submit": {
      const drafts = await prisma.emailDraft.findMany({
        where: { deletedAt: null, status: { in: ["draft", "rejected"] }, contact: { companyId: { in: ids }, deletedAt: null }, ...(actor.role !== "admin" ? { authorType: actor.type, authorId: actor.id } : {}) },
        select: { id: true, contact: { select: { companyId: true, company: { select: { name: true } } } } },
      });
      const results = { submitted: 0, failed: [] as { draftId: string; company: string; reason: string }[] };
      for (const d of drafts) {
        try {
          await submitDraft(actor, d.id);
          results.submitted++;
        } catch (e) {
          const checks = e instanceof AppError ? (e.details as { checks?: { level: string; message: string }[] } | undefined)?.checks : undefined;
          const why = checks?.filter((c) => c.level === "error").map((c) => c.message).join("; ");
          results.failed.push({ draftId: d.id, company: d.contact.company?.name ?? "", reason: why || (e instanceof Error ? e.message : String(e)) });
        }
      }
      const withDrafts = new Set(drafts.map((d) => d.contact.companyId));
      return { ...results, noDraft: ids.filter((id) => !withDrafts.has(id)).length };
    }
    case "add_tag":
    case "remove_tag": {
      const tag = a.tag.toLowerCase();
      const n =
        a.action === "add_tag"
          ? await execute(prisma, sql`UPDATE companies SET tags = array_append(tags, ${tag}), updated_at = now() WHERE id IN (${join(ids)}) AND NOT (${tag} = ANY(tags))`)
          : await execute(prisma, sql`UPDATE companies SET tags = array_remove(tags, ${tag}), updated_at = now() WHERE id IN (${join(ids)}) AND ${tag} = ANY(tags)`);
      await prisma.$transaction((tx) => logActivity(tx, actor, a.action, "company", ids.length === 1 ? ids[0]! : null, null, { tag, companies: ids.length, changed: n }));
      return { changed: n, unchanged: ids.length - n };
    }
    case "exclude":
    case "include": {
      const exclude = a.action === "exclude";
      const reason = exclude ? a.reason : null;
      return prisma.$transaction(async (tx) => {
        const before = await tx.company.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, customFields: true } });
        let changed = 0;
        for (const c of before) {
          const cf = { ...((c.customFields as Record<string, unknown>) ?? {}) };
          if (exclude) cf.excludedReason = reason;
          else delete cf.excludedReason;
          const status = exclude ? "excluded" : "active";
          if (c.status === status && (cf.excludedReason ?? null) === ((c.customFields as Record<string, unknown>)?.excludedReason ?? null)) continue;
          await tx.company.update({ where: { id: c.id }, data: { status, customFields: cf as Prisma.InputJsonValue } });
          await logActivity(tx, actor, exclude ? "exclude" : "include", "company", c.id, { status: c.status }, { status, reason });
          changed++;
        }
        // nothing should go out to an excluded company: cancel its unsent emails
        let cancelled = 0;
        if (exclude) {
          const r = await tx.emailDraft.updateMany({
            where: { deletedAt: null, status: { in: ["draft", "pending_approval", "approved", "scheduled"] }, contact: { companyId: { in: ids } } },
            data: { status: "rejected", rejectionComment: `Company excluded: ${reason}`, scheduledAt: null },
          });
          cancelled = r.count;
        }
        return { changed, unchanged: before.length - changed, emailsCancelled: cancelled };
      });
    }
    case "set_fit": {
      return prisma.$transaction(async (tx) => {
        const before = await tx.company.findMany({ where: { id: { in: ids } }, select: { id: true, fitScore: true } });
        const change = before.filter((c) => c.fitScore !== a.fitScore);
        await tx.company.updateMany({ where: { id: { in: change.map((c) => c.id) } }, data: { fitScore: a.fitScore } });
        for (const c of change) await logActivity(tx, actor, "update", "company", c.id, { fitScore: c.fitScore }, { fitScore: a.fitScore, via: "leads bulk" });
        return { changed: change.length, unchanged: before.length - change.length };
      });
    }
    case "export":
      return { filename: `leads-${new Date().toISOString().slice(0, 10)}.csv`, csv: await leadsCsv(actor, ids) };
  }
}

/** Create one draft per company, to its best contact, from a template. Skips (with a reason) anything it shouldn't write to. */
async function bulkCreateDrafts(actor: Actor, ids: string[], a: { templateId: string; mailboxId?: string | null; submit?: boolean; includeContacted?: boolean }) {
  const t = await prisma.template.findFirst({ where: { id: a.templateId, deletedAt: null } });
  if (!t) notFound("Template");
  const tokens = [...findMergeTokens(t.subject), ...findMergeTokens(t.bodyHtml)];
  const created: { companyId: string; draftId: string; contactId: string; submitted?: boolean; submitError?: string }[] = [];
  const skipped: Skip[] = [];
  for (const id of ids) {
    const lead = await getLeadRow(actor, id);
    const skip = (reason: string) => skipped.push({ companyId: id, company: lead.name, reason });
    if (lead.stage === "excluded") { skip("excluded"); continue; }
    if (lead.stage === "do_not_contact") { skip("do not contact (unsubscribed or bounced)"); continue; }
    if (!lead.bestContact?.email || !lead.bestContact.emailStatus) { skip("no usable email"); continue; }
    if (!a.includeContacted && IN_PROGRESS.has(lead.stage)) { skip("already has an email in progress"); continue; }
    if (!a.includeContacted && CONTACTED.has(lead.stage)) { skip("already emailed"); continue; }
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: lead.bestContact.id }, include: { company: true } });
    const ctx = mergeContext(contact);
    // a token with no value and no fallback would leave a gap in a cold email: skip instead
    const empty = tokens.filter((k) => k.fallback === undefined && !(ctx[k.key] && String(ctx[k.key]).trim()));
    if (empty.length) { skip(`missing ${[...new Set(empty.map((k) => FIELD_NAME[k.key] ?? k.key.replace(/_/g, " ")))].join(", ")}`); continue; }
    const subject = applyMerge(t.subject, ctx).output;
    const bodyHtml = applyMerge(t.bodyHtml, ctx, { html: t.mode !== "plain" }).output;
    const d = await createDraft(actor, { contactId: contact.id, templateId: t.id, mailboxId: a.mailboxId ?? null, subject, bodyHtml, mode: t.mode, isCold: true });
    const row: (typeof created)[number] = { companyId: id, draftId: d.id, contactId: contact.id };
    if (a.submit) {
      try {
        await submitDraft(actor, d.id);
        row.submitted = true;
      } catch (e) {
        row.submitted = false;
        row.submitError = e instanceof Error ? e.message : String(e);
      }
    }
    created.push(row);
  }
  return { created: created.length, skipped: skipped.length, skippedByReason: summarise(skipped), drafts: created, skippedRows: skipped };
}

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(";") : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function leadsCsv(actor: Actor, ids: string[]) {
  const rows: LeadRow[] = [];
  for (const id of ids) rows.push(await getLeadRow(actor, id));
  const head = ["company", "domain", "segment", "country", "city", "size", "fit_score", "stage", "contact_name", "contact_title", "email", "email_status", "decision_maker", "last_emailed", "next_send", "replies", "bounced", "not_interested", "tags", "source", "linkedin"];
  const lines = rows.map((r) =>
    [r.name, r.domain, r.segment, r.country, r.city, r.size, r.fitScore, r.stage, r.bestContact?.name, r.bestContact?.title, r.bestContact?.email, r.bestContact?.emailStatus, r.bestContact?.isDecisionMaker, r.lastEmailedAt, r.nextSendAt ?? r.followUp?.at, r.replies, r.flags.bounced, r.flags.notInterested, r.tags, r.source, r.linkedinUrl]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...lines].join("\n");
}

/* ---------------- saved views ---------------- */

export const savedViewInput = z.object({ name: z.string().trim().min(1).max(80), filters: z.record(z.unknown()) });

export async function listSavedViews(actor: Actor) {
  requireScope(actor, "read");
  return prisma.savedView.findMany({ orderBy: { name: "asc" } });
}

export async function saveView(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const v = savedViewInput.parse(input);
  // keep only real filters, checked against the Leads query
  const { limit: _l, offset: _o, ...filters } = v.filters;
  leadQuery.parse(filters);
  const existing = await prisma.savedView.findFirst({ where: { name: { equals: v.name, mode: "insensitive" } } });
  const view = existing
    ? await prisma.savedView.update({ where: { id: existing.id }, data: { filters: filters as Prisma.InputJsonValue } })
    : await prisma.savedView.create({ data: { name: v.name, filters: filters as Prisma.InputJsonValue, createdBy: actor.name } });
  await prisma.$transaction((tx) => logActivity(tx, actor, existing ? "update" : "create", "saved_view", view.id, null, { name: v.name, filters }));
  return view;
}

export async function deleteSavedView(actor: Actor, id: string) {
  requireScope(actor, "write");
  const v = await prisma.savedView.findUnique({ where: { id } });
  if (!v) notFound("Saved view");
  await prisma.$transaction(async (tx) => {
    await tx.savedView.delete({ where: { id } });
    await logActivity(tx, actor, "delete", "saved_view", id, { name: v.name, filters: v.filters }, null);
  });
  return { ok: true };
}

/* ---------------- today panel ---------------- */

/** What today looks like: room left under the warm-up caps, what's queued, replies to answer, follow-ups due. */
export async function leadsToday(actor: Actor) {
  requireScope(actor, "read");
  const settings = await getSettings();
  const tz = settings.defaultTimezone;
  const now = new Date();
  const start = startOfLocalDay(now, tz);
  const end = startOfLocalDay(now, tz, 1);
  const [boxes, queuedToday, replies, followUps, followUpDrafts] = await Promise.all([
    mailboxStats(actor),
    prisma.emailDraft.count({ where: { deletedAt: null, status: { in: ["approved", "scheduled", "sending"] }, scheduledAt: { gte: start, lt: end } } }),
    // inbound replies nobody has answered: no email sent to that contact after it
    queryRows<{ n: bigint }>(prisma, sql`
      SELECT count(*) AS n FROM messages m
      LEFT JOIN contacts c ON c.id = m.contact_id
      WHERE m.direction = 'inbound' AND NOT m.is_bounce
        AND coalesce(m.classification, 'other') IN ('interested', 'not_now', 'other')
        AND (c.id IS NULL OR c.deleted_at IS NULL)
        AND NOT EXISTS (
          SELECT 1 FROM email_drafts d WHERE d.contact_id = m.contact_id AND d.deleted_at IS NULL AND d.status = 'sent'
            AND d.sent_at > coalesce(m.sent_at, m.created_at))`),
    prisma.enrollment.count({ where: { status: "active", nextSendAt: { not: null, lt: end }, contact: { deletedAt: null } } }),
    prisma.emailDraft.count({ where: { deletedAt: null, status: "pending_approval", stepNo: { gt: 1 } } }),
  ]);
  const usable = boxes.filter((b) => !b.paused);
  return {
    date: localDateKey(now, tz),
    timezone: tz,
    canStillSend: usable.reduce((s, b) => s + b.remaining, 0),
    cap: usable.reduce((s, b) => s + b.cap, 0),
    used: usable.reduce((s, b) => s + b.used, 0),
    mailboxes: boxes.map((b) => ({ address: b.address, used: b.used, cap: b.cap, remaining: b.remaining, paused: b.paused })),
    queuedToday,
    repliesToAnswer: Number(replies[0]?.n ?? 0),
    followUpsDue: followUps,
    followUpsAwaitingApproval: followUpDrafts,
  };
}

/** Everything about one lead for the side drawer: details, contacts, one timeline of emails, replies and follow-ups, notes. */
export async function leadDetail(actor: Actor, companyId: string) {
  requireScope(actor, "read");
  const [row, company] = await Promise.all([
    getLeadRow(actor, companyId),
    prisma.company.findFirst({
      where: { id: companyId, deletedAt: null },
      include: {
        contacts: { where: { deletedAt: null }, orderBy: [{ isDecisionMaker: "desc" }, { createdAt: "asc" }] },
        deals: { where: { deletedAt: null }, select: { id: true, title: true, stage: true, lostReason: true } },
      },
    }),
  ]);
  if (!company) notFound("Company");
  const contactIds = company.contacts.map((c) => c.id);
  const [drafts, messages, enrollments, notes] = await Promise.all([
    prisma.emailDraft.findMany({
      where: { deletedAt: null, contactId: { in: contactIds } },
      select: { id: true, subject: true, status: true, stepNo: true, sentAt: true, scheduledAt: true, createdAt: true, updatedAt: true, contactId: true, authorName: true, rejectionComment: true },
    }),
    prisma.message.findMany({
      where: { direction: "inbound", OR: [{ contactId: { in: contactIds } }, { companyId }] },
      select: { id: true, subject: true, classification: true, isBounce: true, fromAddress: true, sentAt: true, createdAt: true, contactId: true, bodyText: true },
    }),
    prisma.enrollment.findMany({
      where: { contactId: { in: contactIds } },
      include: { sequence: { select: { name: true, steps: { select: { stepNo: true } } } } },
    }),
    prisma.note.findMany({ where: { deletedAt: null, OR: [{ companyId }, { contactId: { in: contactIds } }] }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const name = (id: string | null) => {
    const c = company.contacts.find((x) => x.id === id);
    return c ? [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email : null;
  };
  type Item = { kind: "email" | "reply" | "bounce" | "follow_up" | "note"; at: Date; title: string; detail?: string | null; status?: string; id: string; who?: string | null };
  const items: Item[] = [
    ...drafts.map<Item>((d) => ({
      kind: "email",
      id: d.id,
      at: d.sentAt ?? d.scheduledAt ?? d.updatedAt,
      title: d.subject,
      status: d.status,
      detail: d.stepNo && d.stepNo > 1 ? `Follow-up ${d.stepNo - 1}` : d.rejectionComment,
      who: name(d.contactId),
    })),
    ...messages.map<Item>((m) => ({
      kind: m.isBounce ? "bounce" : "reply",
      id: m.id,
      at: m.sentAt ?? m.createdAt,
      title: m.subject,
      status: m.classification ?? undefined,
      detail: (m.bodyText ?? "").replace(/\s+/g, " ").slice(0, 200),
      who: name(m.contactId) ?? m.fromAddress,
    })),
    ...enrollments.map<Item>((e) => ({
      kind: "follow_up",
      id: e.id,
      at: e.nextSendAt ?? e.updatedAt,
      title: `${e.sequence.name}: step ${e.currentStep} of ${e.sequence.steps.length}`,
      status: e.status,
      detail: e.stopReason,
      who: name(e.contactId),
    })),
    ...notes.map<Item>((n) => ({ kind: "note", id: n.id, at: n.createdAt, title: n.text.slice(0, 500), who: n.createdBy ?? name(n.contactId) })),
  ].sort((x, y) => y.at.getTime() - x.at.getTime());
  return { lead: row, company, notes, timeline: items };
}
