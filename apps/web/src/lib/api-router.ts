import "server-only";
import { z, type ZodTypeAny } from "zod";
import * as core from "@crm/core";
import type { Actor } from "@crm/core";

export interface RouteCtx {
  actor: Actor;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  user: { id: string; email: string; name: string } | null;
}

export interface RouteDef {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string; // e.g. /companies/{id}
  summary: string;
  tag: string;
  scope: core.Scope;
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  adminOnly?: boolean;
  handler: (ctx: RouteCtx) => Promise<unknown>;
}

const q = (s: URLSearchParams) => Object.fromEntries(s.entries());
const idList = z.object({ ids: z.array(z.string()).min(1) });

const bulkApproveBody = idList.merge(core.scheduleInput).extend({
  scheduledAt: z.string().nullish(),
  followUps: z.boolean().optional(),
  spreadDays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(14).optional(),
  spread: z.enum(["weekdays"]).nullish(),
});

/** limit/offset from the query string (validated again by the service) */
const page = (query: URLSearchParams) => ({
  limit: query.get("limit") ? Number(query.get("limit")) : undefined,
  offset: query.get("offset") ? Number(query.get("offset")) : undefined,
});

/** Query string → Leads query (repeated keys such as ?stage=a&stage=b become a list). */
const leadParams = (query: URLSearchParams) => {
  const out: Record<string, string> = {};
  for (const k of new Set(query.keys())) out[k] = query.getAll(k).join(",");
  return out;
};

export const routes: RouteDef[] = [
  /* ---------- leads ---------- */
  { method: "GET", path: "/companies", tag: "Companies", scope: "read", summary: "List companies with filters", query: core.leadSearch,
    handler: ({ actor, query }) => core.listCompanies(actor, q(query)) },
  { method: "POST", path: "/companies", tag: "Companies", scope: "write", summary: "Create a company", body: core.companyInput,
    handler: ({ actor, body }) => core.createCompany(actor, body) },
  { method: "GET", path: "/companies/{id}", tag: "Companies", scope: "read", summary: "Get a company with contacts, deals, notes, tasks",
    handler: ({ actor, params }) => core.getCompany(actor, params.id!) },
  { method: "PATCH", path: "/companies/{id}", tag: "Companies", scope: "write", summary: "Update a company", body: core.companyUpdate,
    handler: ({ actor, params, body }) => core.updateCompany(actor, params.id!, body) },
  { method: "DELETE", path: "/companies/{id}", tag: "Companies", scope: "write", summary: "Soft-delete a company (non-admins get an approval request)",
    handler: ({ actor, params }) => core.deleteCompany(actor, params.id!) },
  { method: "GET", path: "/facets", tag: "Companies", scope: "read", summary: "Distinct segments and countries",
    handler: ({ actor }) => core.distinctValues(actor) },

  { method: "GET", path: "/contacts", tag: "Contacts", scope: "read", summary: "List contacts with filters", query: core.leadSearch,
    handler: ({ actor, query }) => core.listContacts(actor, q(query)) },
  { method: "POST", path: "/contacts", tag: "Contacts", scope: "write", summary: "Create a contact", body: core.contactInput,
    handler: ({ actor, body }) => core.createContact(actor, body) },
  { method: "GET", path: "/contacts/{id}", tag: "Contacts", scope: "read", summary: "Get a contact",
    handler: ({ actor, params }) => core.getContact(actor, params.id!) },
  { method: "PATCH", path: "/contacts/{id}", tag: "Contacts", scope: "write", summary: "Update a contact", body: core.contactUpdate,
    handler: ({ actor, params, body }) => core.updateContact(actor, params.id!, body) },
  { method: "POST", path: "/contacts/{id}/verify", tag: "Contacts", scope: "write", summary: "Check the contact's email with the verification service now",
    handler: ({ actor, params }) => core.verifyContactEmail(actor, params.id!) },
  { method: "DELETE", path: "/contacts/{id}", tag: "Contacts", scope: "write", summary: "Soft-delete a contact (non-admins get an approval request)",
    handler: ({ actor, params }) => core.deleteContact(actor, params.id!) },

  { method: "POST", path: "/leads", tag: "Leads", scope: "write", summary: "Create a lead: company (deduped by domain) + optional contact + new deal", body: core.createLeadInput,
    handler: ({ actor, body }) => core.createLead(actor, body) },
  { method: "POST", path: "/leads/import", tag: "Leads", scope: "write", summary: "Bulk import rows (dedupe by domain)",
    body: z.object({ rows: z.array(core.importRow), source: z.string().optional(), createDeals: z.boolean().optional() }),
    handler: ({ actor, body }) => {
      const b = body as { rows: unknown[]; source?: string; createDeals?: boolean };
      return core.bulkImport(actor, b.rows, { source: b.source, createDeals: b.createDeals });
    } },
  { method: "GET", path: "/timeline", tag: "Leads", scope: "read", summary: "Activity timeline for a contact or company",
    query: z.object({ contactId: z.string().optional(), companyId: z.string().optional() }),
    handler: ({ actor, query }) => core.timeline(actor, { contactId: query.get("contactId") ?? undefined, companyId: query.get("companyId") ?? undefined }) },

  /* ---------- leads workspace ---------- */
  { method: "GET", path: "/leads", tag: "Leads", scope: "read",
    summary: "Leads with their outreach stage. Filters: category, stage (comma list), country, size, fitMin, emailStatus, source, tags, hasLinkedin, q; sort, dir; limit, offset. Returns { items, total, limit, offset, stageCounts }",
    query: core.leadQuery, handler: ({ actor, query }) => core.listLeads(actor, leadParams(query)) },
  { method: "GET", path: "/leads/counts", tag: "Leads", scope: "read", summary: "Lead counts per stage and per category tab, under the same filters",
    query: core.leadQuery.omit({ limit: true, offset: true, sort: true, dir: true }), handler: ({ actor, query }) => core.leadStageCounts(actor, leadParams(query)) },
  { method: "GET", path: "/leads/today", tag: "Leads", scope: "read", summary: "Room left today under warm-up caps, queued for today, replies to answer, follow-ups due",
    handler: ({ actor }) => core.leadsToday(actor) },
  { method: "POST", path: "/leads/bulk", tag: "Leads", scope: "write",
    summary: "Bulk action on companyIds or every lead matching `query`: create_drafts, submit, add_tag, remove_tag, exclude, include, set_fit, export",
    body: core.leadBulkInput, handler: ({ actor, body }) => core.leadBulk(actor, body) },
  { method: "GET", path: "/leads/views", tag: "Leads", scope: "read", summary: "Saved views", handler: ({ actor }) => core.listSavedViews(actor) },
  { method: "POST", path: "/leads/views", tag: "Leads", scope: "write", summary: "Save a filter combination by name (same name overwrites)", body: core.savedViewInput,
    handler: ({ actor, body }) => core.saveView(actor, body) },
  { method: "DELETE", path: "/leads/views/{id}", tag: "Leads", scope: "write", summary: "Delete a saved view", handler: ({ actor, params }) => core.deleteSavedView(actor, params.id!) },
  { method: "GET", path: "/leads/{id}", tag: "Leads", scope: "read", summary: "One lead: stage, company, contacts, notes and one timeline of emails, replies and follow-ups",
    handler: ({ actor, params }) => core.leadDetail(actor, params.id!) },

  /* ---------- deals ---------- */
  { method: "GET", path: "/deals", tag: "Deals", scope: "read", summary: "List deals",
    query: core.pageInput.extend({ companyId: z.string().optional(), stage: z.enum(core.STAGES).optional() }),
    handler: ({ actor, query }) => core.listDealsPage(actor, { companyId: query.get("companyId") ?? undefined, stage: (query.get("stage") as core.DealStage) || undefined, ...page(query) }) },
  { method: "GET", path: "/pipeline", tag: "Deals", scope: "read", summary: "Deals grouped by stage",
    handler: ({ actor }) => core.pipeline(actor) },
  { method: "POST", path: "/deals", tag: "Deals", scope: "write", summary: "Create a deal", body: core.dealInput,
    handler: ({ actor, body }) => core.createDeal(actor, body) },
  { method: "GET", path: "/deals/{id}", tag: "Deals", scope: "read", summary: "Get a deal",
    handler: ({ actor, params }) => core.getDeal(actor, params.id!) },
  { method: "PATCH", path: "/deals/{id}", tag: "Deals", scope: "write", summary: "Update a deal", body: core.dealUpdate,
    handler: ({ actor, params, body }) => core.updateDeal(actor, params.id!, body) },
  { method: "POST", path: "/deals/{id}/stage", tag: "Deals", scope: "write", summary: "Move a deal to a pipeline stage",
    body: z.object({ stage: z.enum(core.STAGES), position: z.number().optional(), lostReason: z.enum(core.LOST_REASONS).nullish() }),
    handler: ({ actor, params, body }) => {
      const b = body as { stage: string; position?: number; lostReason?: string | null };
      return core.moveDealStage(actor, params.id!, b.stage, b.position, b.lostReason);
    } },
  { method: "DELETE", path: "/deals/{id}", tag: "Deals", scope: "write", summary: "Soft-delete a deal",
    handler: ({ actor, params }) => core.deleteDeal(actor, params.id!) },

  /* ---------- tasks & notes ---------- */
  { method: "GET", path: "/tasks", tag: "Tasks", scope: "read", summary: "List tasks",
    query: core.pageInput.extend({ done: z.enum(["true", "false"]).optional() }),
    handler: ({ actor, query }) => core.listTasksPage(actor, { done: query.has("done") ? query.get("done") === "true" : undefined, ...page(query) }) },
  { method: "POST", path: "/tasks", tag: "Tasks", scope: "write", summary: "Create a task on a contact, deal or company", body: core.taskInput,
    handler: ({ actor, body }) => core.createTask(actor, body) },
  { method: "PATCH", path: "/tasks/{id}", tag: "Tasks", scope: "write", summary: "Update or complete a task",
    body: z.object({ text: z.string().optional(), dueAt: z.string().nullable().optional(), done: z.boolean().optional() }),
    handler: ({ actor, params, body }) => core.updateTask(actor, params.id!, body as never) },
  { method: "DELETE", path: "/tasks/{id}", tag: "Tasks", scope: "write", summary: "Soft-delete a task",
    handler: ({ actor, params }) => core.deleteTask(actor, params.id!) },
  { method: "POST", path: "/notes", tag: "Tasks", scope: "write", summary: "Add a note", body: core.noteInput,
    handler: ({ actor, body }) => core.addNote(actor, body) },
  { method: "DELETE", path: "/notes/{id}", tag: "Tasks", scope: "write", summary: "Soft-delete a note",
    handler: ({ actor, params }) => core.deleteNote(actor, params.id!) },

  /* ---------- stats & activity ---------- */
  { method: "GET", path: "/stats", tag: "Reporting", scope: "read", summary: "Pipeline and lead numbers", handler: ({ actor }) => core.getStats(actor) },
  { method: "GET", path: "/activity", tag: "Reporting", scope: "read", summary: "Activity log (filter by actor, entity)",
    query: z.object({ actor: z.enum(["user", "claude"]).optional(), entity: z.string().optional(), cursor: z.string().optional() }),
    handler: ({ actor, query }) =>
      core.listActivity(actor, {
        actor: (query.get("actor") as "user" | "claude") || undefined,
        entity: query.get("entity") || undefined,
        entityId: query.get("entityId") || undefined,
        cursor: query.get("cursor") || undefined,
        limit: query.get("limit") ? Number(query.get("limit")) : undefined,
      }) },

  /* ---------- templates ---------- */
  { method: "GET", path: "/templates", tag: "Email", scope: "read", summary: "List templates and snippets",
    handler: ({ actor, query }) => core.listTemplates(actor, (query.get("kind") as "email" | "snippet") || undefined) },
  { method: "POST", path: "/templates", tag: "Email", scope: "write", summary: "Create a template or snippet", body: core.templateInput,
    handler: ({ actor, body }) => core.createTemplate(actor, body) },
  { method: "GET", path: "/templates/{id}", tag: "Email", scope: "read", summary: "Get a template with versions",
    handler: ({ actor, params }) => core.getTemplate(actor, params.id!) },
  { method: "PATCH", path: "/templates/{id}", tag: "Email", scope: "write", summary: "Update a template (new version on content change)", body: core.templateInput.partial(),
    handler: ({ actor, params, body }) => core.updateTemplate(actor, params.id!, body) },
  { method: "DELETE", path: "/templates/{id}", tag: "Email", scope: "write", summary: "Soft-delete a template",
    handler: ({ actor, params }) => core.deleteTemplate(actor, params.id!) },

  /* ---------- emails ---------- */
  { method: "GET", path: "/emails", tag: "Email", scope: "read", summary: "List email drafts (non-admins see their own). Paged: limit, offset; returns { items, total, limit, offset }",
    query: core.pageInput.extend({ status: z.string().optional(), mine: z.enum(["true", "false"]).optional(), contactId: z.string().optional() }),
    handler: ({ actor, query }) =>
      core.listDraftsPage(actor, { status: (query.get("status") as core.DraftStatus) || undefined, mine: query.get("mine") === "true", contactId: query.get("contactId") || undefined, ...page(query) }) },
  { method: "POST", path: "/emails", tag: "Email", scope: "write", summary: "Create a draft", body: core.draftInput,
    handler: ({ actor, body }) => core.createDraft(actor, body) },
  { method: "POST", path: "/emails/preview", tag: "Email", scope: "read", summary: "Render unsaved content against a contact and run checks",
    body: z.object({ contactId: z.string(), mailboxId: z.string().nullish(), subject: z.string(), bodyHtml: z.string(), mode: z.enum(["rich", "plain"]).optional(), isCold: z.boolean().optional(), network: z.boolean().optional() }),
    handler: ({ actor, body }) => core.previewEmail(actor, body as never) },
  { method: "GET", path: "/emails/queue", tag: "Approvals", scope: "read", adminOnly: true, summary: "Emails waiting for approval",
    handler: ({ actor }) => core.approvalQueue(actor) },
  { method: "POST", path: "/emails/bulk-approve/preview", tag: "Approvals", scope: "read", adminOnly: true,
    summary: "When each email in a batch would go out (nothing is saved). Same options as bulk-approve, including spread=weekdays",
    body: bulkApproveBody,
    handler: ({ actor, body }) => {
      const b = body as core.BulkApproveOptions & { ids: string[] };
      return core.previewBulkApprove(actor, b.ids, { ...b, at: b.at ?? (b.scheduledAt ? String(b.scheduledAt) : null) });
    } },
  { method: "POST", path: "/emails/bulk-approve", tag: "Approvals", scope: "send", adminOnly: true,
    summary: "Approve several emails. spread=weekdays fills each weekday up to the mailbox limit; spreadDays shares them over chosen dates",
    body: bulkApproveBody,
    handler: ({ actor, body }) => {
      const b = body as core.BulkApproveOptions & { ids: string[] };
      return core.bulkApprove(actor, b.ids, { ...b, at: b.at ?? (b.scheduledAt ? String(b.scheduledAt) : null) });
    } },
  { method: "GET", path: "/emails/{id}", tag: "Email", scope: "read", summary: "Get a draft with version history",
    handler: ({ actor, params }) => core.getDraft(actor, params.id!) },
  { method: "PATCH", path: "/emails/{id}", tag: "Email", scope: "write", summary: "Edit a draft", body: core.draftUpdate,
    handler: ({ actor, params, body }) => core.updateDraft(actor, params.id!, body) },
  { method: "DELETE", path: "/emails/{id}", tag: "Email", scope: "write", summary: "Soft-delete a draft",
    handler: ({ actor, params }) => core.deleteDraft(actor, params.id!) },
  { method: "POST", path: "/emails/{id}/submit", tag: "Email", scope: "write", summary: "Submit a draft for approval (runs pre-send checks)",
    handler: ({ actor, params }) => core.submitDraft(actor, params.id!) },
  { method: "POST", path: "/emails/{id}/approve", tag: "Approvals", scope: "send", adminOnly: true,
    summary: "Approve and schedule. preset=next_weekday_morning|tomorrow_morning, weekdaysOnly, followUps (day 3 and 7 follow-ups for a first cold email). mode=slot (next allowed time, not before `at`) or exact (precisely `at`). `at` is ISO or local YYYY-MM-DDTHH:MM in `timezone` (recipient | mailbox | IANA zone).",
    body: core.scheduleInput.extend({ scheduledAt: z.string().nullish(), followUps: z.boolean().optional() }),
    handler: ({ actor, params, body }) => core.approveDraft(actor, params.id!, body as never) },
  { method: "POST", path: "/emails/{id}/schedule-preview", tag: "Scheduling", scope: "read", summary: "When would this email go out? Same rules as approving, nothing saved",
    body: core.scheduleInput,
    handler: ({ actor, params, body }) => core.previewSchedule(actor, params.id!, body as never) },
  { method: "POST", path: "/emails/{id}/reschedule", tag: "Scheduling", scope: "send", adminOnly: true, summary: "Move a scheduled email",
    body: core.scheduleInput,
    handler: ({ actor, params, body }) => core.rescheduleDraft(actor, params.id!, body as never) },
  { method: "POST", path: "/emails/{id}/unschedule", tag: "Scheduling", scope: "send", adminOnly: true, summary: "Take an email off the schedule (back to draft)",
    handler: ({ actor, params }) => core.unscheduleDraft(actor, params.id!) },
  { method: "POST", path: "/emails/{id}/retry", tag: "Scheduling", scope: "send", adminOnly: true, summary: "Retry a failed email now",
    handler: ({ actor, params }) => core.retryFailed(actor, params.id!) },
  { method: "POST", path: "/emails/{id}/send", tag: "Email", scope: "write", summary: "Ask to send: admins schedule it, others submit it for approval",
    body: z.object({ preferredAt: z.string().nullish() }),
    handler: ({ actor, params, body }) => core.requestSend(actor, params.id!, body as never) },
  { method: "GET", path: "/schedule", tag: "Scheduling", scope: "read", summary: "Queued emails and mailbox caps, day by day",
    handler: ({ actor, query }) => core.scheduleOverview(actor, { days: Number(query.get("days") ?? 14) }) },

  /* ---------- sequences ---------- */
  { method: "GET", path: "/sequences", tag: "Sequences", scope: "read", summary: "List sequences", handler: ({ actor }) => core.listSequences(actor) },
  { method: "POST", path: "/sequences", tag: "Sequences", scope: "write", summary: "Create a sequence", body: core.sequenceInput,
    handler: ({ actor, body }) => core.createSequence(actor, body) },
  { method: "GET", path: "/sequences/{id}", tag: "Sequences", scope: "read", summary: "Sequence with steps and enrollments",
    handler: ({ actor, params }) => core.getSequence(actor, params.id!) },
  { method: "PATCH", path: "/sequences/{id}", tag: "Sequences", scope: "write", summary: "Replace a sequence's settings and steps", body: core.sequenceInput,
    handler: ({ actor, params, body }) => core.updateSequence(actor, params.id!, body) },
  { method: "DELETE", path: "/sequences/{id}", tag: "Sequences", scope: "write", adminOnly: true, summary: "Delete a sequence (stops its enrollments)",
    handler: ({ actor, params }) => core.deleteSequence(actor, params.id!) },
  { method: "POST", path: "/sequences/{id}/status", tag: "Sequences", scope: "write", adminOnly: true, summary: "Pause or resume a sequence",
    body: z.object({ status: z.enum(["active", "paused"]) }),
    handler: ({ actor, params, body }) => core.setSequenceStatus(actor, params.id!, (body as { status: "active" | "paused" }).status) },
  { method: "POST", path: "/enrollments", tag: "Sequences", scope: "write", summary: "Enroll contacts (needs approval unless you are an admin)", body: core.enrollInput,
    handler: ({ actor, body }) => core.enrollContacts(actor, body) },
  { method: "POST", path: "/enrollments/{id}/status", tag: "Sequences", scope: "write", adminOnly: true, summary: "Pause, resume or stop an enrollment",
    body: z.object({ status: z.enum(["active", "paused", "stopped"]) }),
    handler: ({ actor, params, body }) => core.setEnrollmentStatus(actor, params.id!, (body as { status: "active" | "paused" | "stopped" }).status) },

  /* ---------- inbox ---------- */
  { method: "GET", path: "/inbox", tag: "Inbox", scope: "read", summary: "Replies and bounces from leads", query: core.inboxQuery,
    handler: ({ actor, query }) => core.listInbox(actor, q(query)) },
  { method: "POST", path: "/inbox/{id}/link", tag: "Inbox", scope: "write", summary: "Link a reply from someone who isn't a contact yet: { contactId } or { create: { firstName, lastName, title } }",
    body: core.linkMessageInput, handler: ({ actor, params, body }) => core.linkMessageToContact(actor, params.id!, body) },
  { method: "GET", path: "/inbox/{id}", tag: "Inbox", scope: "read", summary: "A reply with its whole thread",
    handler: ({ actor, params }) => core.getThread(actor, params.id!) },
  { method: "POST", path: "/inbox/{id}/classify", tag: "Inbox", scope: "write", summary: "Set a reply's classification",
    body: z.object({ classification: z.enum(core.CLASSIFICATIONS) }),
    handler: ({ actor, params, body }) => core.classifyReply(actor, params.id!, (body as { classification: string }).classification) },
  { method: "POST", path: "/inbox/{id}/read", tag: "Inbox", scope: "write", summary: "Mark read or unread", body: z.object({ read: z.boolean() }),
    handler: ({ actor, params, body }) => core.markRead(actor, params.id!, (body as { read: boolean }).read) },
  { method: "POST", path: "/inbox/sync", tag: "Inbox", scope: "read", summary: "Pull new mail now", handler: ({ actor }) => core.syncNow(actor) },
  { method: "POST", path: "/emails/{id}/reject", tag: "Approvals", scope: "send", adminOnly: true, summary: "Reject with a comment (returns to author)",
    body: z.object({ comment: z.string().min(1) }),
    handler: ({ actor, params, body }) => core.rejectDraft(actor, params.id!, (body as { comment: string }).comment) },
  { method: "POST", path: "/emails/{id}/test", tag: "Email", scope: "write", summary: "Send a test copy to yourself. prefix=false leaves the subject exactly as it is",
    body: z.object({ prefix: z.boolean().optional() }).optional(),
    handler: ({ actor, params, user, body }) => {
      if (!user) throw new core.AppError("forbidden", "Sign in to the web app to send tests");
      return core.sendTestToSelf(actor, params.id!, user.email, { prefix: (body as { prefix?: boolean } | undefined)?.prefix });
    } },
  { method: "POST", path: "/emails/{id}/follow-ups", tag: "Sequences", scope: "write", adminOnly: true,
    summary: "Start follow-ups on an email that was already sent: the follow-up sequence, timed from its send date and threaded on its Message-ID",
    body: z.object({ sequenceId: z.string().nullish() }).optional(),
    handler: ({ actor, params, body }) => core.startFollowUps(actor, params.id!, (body as { sequenceId?: string | null } | undefined)?.sequenceId) },
  { method: "GET", path: "/emails/{id}/diff", tag: "Email", scope: "read", summary: "Diff against the source template",
    handler: ({ actor, params }) => core.diffAgainstTemplate(actor, params.id!) },
  { method: "GET", path: "/emails/{id}/checks", tag: "Email", scope: "read", summary: "Render and run pre-send checks for a saved draft",
    handler: async ({ actor, params }) => {
      const d = await core.getDraft(actor, params.id!);
      return core.previewEmail(actor, { contactId: d.contactId, mailboxId: d.mailboxId, subject: d.subject, bodyHtml: d.bodyHtml, mode: d.mode, isCold: d.isCold, network: true });
    } },
  { method: "GET", path: "/emails/{id}/mime", tag: "Email", scope: "read", summary: "Raw MIME that would be sent",
    handler: async ({ actor, params }) => ({ mime: await core.draftMime(actor, params.id!) }) },

  /* ---------- approvals ---------- */
  { method: "GET", path: "/approvals", tag: "Approvals", scope: "read", summary: "List approval requests",
    query: core.pageInput.extend({ status: z.enum(["pending", "approved", "rejected"]).optional() }),
    handler: ({ actor, query }) => core.listApprovalsPage(actor, (query.get("status") as "pending" | "approved" | "rejected") || "pending", page(query)) },
  { method: "GET", path: "/approvals/{id}", tag: "Approvals", scope: "read", summary: "Approval status",
    handler: ({ actor, params }) => core.getApprovalStatus(actor, params.id!) },
  { method: "POST", path: "/approvals/{id}/decide", tag: "Approvals", scope: "send", adminOnly: true, summary: "Approve or reject a request",
    body: z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().optional() }),
    handler: ({ actor, params, body }) => {
      const b = body as { decision: "approve" | "reject"; comment?: string };
      return core.decideApproval(actor, params.id!, b.decision, b.comment);
    } },
  { method: "POST", path: "/delete-requests", tag: "Approvals", scope: "write", summary: "Request deletion of records (always goes to approval)",
    body: z.object({ entity: z.enum(["company", "contact", "deal"]), ids: z.array(z.string()).min(1) }),
    handler: ({ actor, body }) => {
      const b = body as { entity: "company" | "contact" | "deal"; ids: string[] };
      return core.requestDelete(actor, b.entity, b.ids);
    } },

  /* ---------- admin ---------- */
  { method: "GET", path: "/mailboxes", tag: "Admin", scope: "read", summary: "List mailboxes (no passwords)", handler: ({ actor }) => core.listMailboxes(actor) },
  { method: "POST", path: "/mailboxes", tag: "Admin", scope: "write", adminOnly: true, summary: "Add a mailbox", body: core.mailboxInput,
    handler: ({ actor, body }) => core.createMailbox(actor, body) },
  { method: "PATCH", path: "/mailboxes/{id}", tag: "Admin", scope: "write", adminOnly: true, summary: "Edit a mailbox", body: core.mailboxUpdate,
    handler: ({ actor, params, body }) => core.updateMailbox(actor, params.id!, body) },
  { method: "POST", path: "/mailboxes/{id}/test", tag: "Admin", scope: "write", adminOnly: true, summary: "Log in over SMTP and IMAP",
    handler: ({ actor, params }) => core.testMailbox(actor, params.id!) },
  { method: "GET", path: "/mailbox-stats", tag: "Admin", scope: "read", summary: "Today's sends and caps per mailbox", handler: ({ actor }) => core.mailboxStats(actor) },
  { method: "GET", path: "/settings", tag: "Admin", scope: "read", summary: "Business settings", handler: ({ actor }) => core.readSettings(actor) },
  { method: "PATCH", path: "/settings", tag: "Admin", scope: "write", adminOnly: true, summary: "Update business settings", body: core.settingsSchema.partial(),
    handler: ({ actor, body }) => core.updateSettings(actor, body) },
  { method: "GET", path: "/settings/verification", tag: "Admin", scope: "read", summary: "Email verification setup (never returns the key)",
    handler: ({ actor }) => core.verifierStatus(actor) },
  { method: "POST", path: "/settings/verification-key", tag: "Admin", scope: "write", adminOnly: true, summary: "Save or clear the verification service's API key",
    body: z.object({ key: z.string().max(200).nullable() }),
    handler: ({ actor, body }) => core.setVerifierKey(actor, (body as { key: string | null }).key) },
  { method: "GET", path: "/users", tag: "Admin", scope: "read", adminOnly: true, summary: "List users", handler: ({ actor }) => core.listUsers(actor) },
  { method: "POST", path: "/users", tag: "Admin", scope: "write", adminOnly: true, summary: "Add a user", body: core.newUserInput,
    handler: ({ actor, body }) => core.createUser(actor, body) },
  { method: "PATCH", path: "/users/{id}", tag: "Admin", scope: "write", adminOnly: true, summary: "Enable or disable a user", body: z.object({ disabled: z.boolean() }),
    handler: ({ actor, params, body }) => core.setUserDisabled(actor, params.id!, (body as { disabled: boolean }).disabled) },
  { method: "GET", path: "/api-keys", tag: "Admin", scope: "read", adminOnly: true, summary: "List API keys", handler: ({ actor }) => core.listApiKeys(actor) },
  { method: "POST", path: "/api-keys", tag: "Admin", scope: "write", adminOnly: true, summary: "Create an API key (shown once)", body: core.apiKeyInput,
    handler: ({ actor, body }) => core.createApiKey(actor, body) },
  { method: "DELETE", path: "/api-keys/{id}", tag: "Admin", scope: "write", adminOnly: true, summary: "Revoke an API key",
    handler: ({ actor, params }) => core.revokeApiKey(actor, params.id!) },
];

export function matchRoute(method: string, segments: string[]) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const parts = r.path.split("/").filter(Boolean);
    if (parts.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (p.startsWith("{")) params[p.slice(1, -1)] = decodeURIComponent(segments[i]!);
      else if (p !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route: r, params };
  }
  return null;
}
