import { z } from "zod";
import * as core from "@crm/core";
import type { Actor } from "@crm/core";

/**
 * Claude's tools. Each is a thin wrapper over a packages/core service, so the
 * same rules apply as in the web app. Tools that would send, enroll or delete
 * never act: they create an approval row and return its id.
 */
export interface ToolDef {
  name: string;
  description: string;
  input: z.ZodRawShape;
  run: (actor: Actor, args: Record<string, unknown>) => Promise<unknown>;
}

const stage = z.enum(core.STAGES);
const emailStatus = z.enum(core.EMAIL_STATUSES);

const companyShape = {
  name: z.string().describe("Company name"),
  domain: z.string().optional().describe("Company domain or website, e.g. studiox.co.uk (used to dedupe). Leave out when the lead has no website; then companies are matched by exact name."),
  segment: z.string().optional().describe("e.g. 'Design agency', 'Marketing agency'"),
  country: z.string().optional().describe("UK, US, AU or NZ"),
  city: z.string().optional(),
  size: z.string().optional().describe("Headcount band, e.g. '2-10'"),
  fitScore: z.number().int().min(0).max(100).optional().describe("0-100, how well they fit the ideal client profile"),
  source: z.string().optional().describe("Where you found them"),
  tags: z.array(z.string()).optional(),
  sharedEmail: z.string().optional().describe("Shared inbox, e.g. hello@agency.co.uk"),
  phone: z.string().optional(),
  linkedinUrl: z.string().optional().describe("Company LinkedIn page URL"),
  teamSize: z.number().int().min(0).optional().describe("Number of people"),
  platform: z.enum(core.PLATFORMS).optional().describe("What their own site is built on"),
  outsourcingSignal: z.enum(core.OUTSOURCING_SIGNALS).optional().describe("Do they outsource builds? likely, in_house, says_no or unknown"),
  isCompetitor: z.boolean().optional().describe("True if they sell the same white-label service we do"),
  researchStatus: z.enum(core.RESEARCH_STATUSES).optional().describe("Setting 'done' stamps today's date unless researchedAt is given"),
  researchedAt: z.string().optional().describe("ISO date the research was done"),
  customFields: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().describe("Any extra facts as a flat JSON object. Replaces the whole object, so send the existing keys too."),
};
const contactShape = {
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  title: z.string().optional(),
  email: z.string().optional(),
  emailStatus: emailStatus.optional(),
  linkedinUrl: z.string().optional(),
  city: z.string().optional(),
  timezone: z.string().optional().describe("IANA zone, e.g. Europe/London"),
  customLine: z.string().optional().describe("A personalised opening line, used as {{custom_line}}"),
  emailSource: z.enum(core.EMAIL_SOURCES).optional().describe("Where the email address came from: apollo, website, guessed, linkedin, referral or other"),
  isDecisionMaker: z.boolean().optional(),
  isPrimary: z.boolean().optional().describe("The main contact for the company; setting it clears it on the others"),
  phone: z.string().optional(),
  linkedinStatus: z.string().optional().describe("e.g. requested, connected, messaged"),
};

/** Strip bulky fields so tool results stay compact. */
function compactCompany(c: Record<string, unknown>) {
  const { createdAt, updatedAt, deletedAt, ...rest } = c;
  void createdAt; void updatedAt; void deletedAt;
  return rest;
}

export const tools: ToolDef[] = [
  {
    name: "search_leads",
    description:
      "Search companies (with their stage and contact count) by text, segment, country, pipeline stage, minimum fit score, contact email status or tag. Returns up to `limit` rows (default 25) and the total.",
    input: {
      q: z.string().optional().describe("Free text: name, domain or contact email"),
      segment: z.string().optional(),
      country: z.string().optional(),
      stage: stage.optional(),
      minFit: z.number().int().optional(),
      unscored: z.boolean().optional().describe("Only companies with no fit score yet"),
      emailStatus: emailStatus.optional(),
      tag: z.string().optional(),
      researchStatus: z.enum(core.RESEARCH_STATUSES).optional(),
      outsourcingSignal: z.enum(core.OUTSOURCING_SIGNALS).optional(),
      platform: z.string().optional(),
      competitors: z.enum(["include", "exclude", "only"]).optional().describe("Default include"),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    run: async (actor, a) => {
      const r = await core.listCompanies(actor, { ...a, limit: (a.limit as number) ?? 25 } as core.LeadSearch);
      return {
        total: r.total,
        companies: r.items.map((c) => ({
          id: c.id, name: c.name, domain: c.domain, segment: c.segment, country: c.country, fitScore: c.fitScore,
          stage: c.deals[0]?.stage ?? null, dealId: c.deals[0]?.id ?? null, contacts: c._count.contacts, tags: c.tags,
          researchStatus: c.researchStatus, outsourcingSignal: c.outsourcingSignal, isCompetitor: c.isCompetitor,
        })),
      };
    },
  },
  {
    name: "list_leads",
    description:
      "The Leads workspace: companies with their outreach stage (excluded, do_not_contact, interested, replied, in_sequence, emailed, queued, awaiting_approval, drafted, ready, ready_risky, needs_contact), best contact, last emailed, next send, replies and follow-up step. Use it to pick who to email next: e.g. stage ready, category design, fitMin 80. Category is hiring, design, marketing, web, white_label, apollo-YYYY-MM, uncategorised or all. Default sort: fit score, verified email first. Page with offset.",
    input: {
      category: z.string().optional(),
      stage: z.array(z.enum(core.LEAD_STAGES)).optional(),
      country: z.array(z.string()).optional(),
      size: z.enum(core.SIZE_BANDS).optional(),
      fitMin: z.number().int().min(0).max(100).optional(),
      emailStatus: z.enum(["valid", "risky", "unverified", "invalid", "bounced", "none"]).optional(),
      source: z.string().optional(),
      tags: z.array(z.string()).optional().describe("Companies with any of these tags"),
      hasLinkedin: z.boolean().optional(),
      q: z.string().optional().describe("Company, domain, or a person's name or email"),
      sort: z.enum(core.LEAD_SORTS).optional(),
      dir: z.enum(["asc", "desc"]).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    },
    run: async (actor, a) => {
      const r = await core.listLeads(actor, { ...a, limit: (a.limit as number) ?? 25 });
      return { total: r.total, offset: r.offset, limit: r.limit, stageCounts: r.stageCounts, leads: r.items };
    },
  },
  {
    name: "lead_stage_counts",
    description: "How many leads are in each outreach stage and each category tab, under optional filters (same as list_leads). Use it for a quick overview before list_leads.",
    input: {
      category: z.string().optional(),
      country: z.array(z.string()).optional(),
      fitMin: z.number().int().min(0).max(100).optional(),
      tags: z.array(z.string()).optional(),
      emailStatus: z.enum(["valid", "risky", "unverified", "invalid", "bounced", "none"]).optional(),
    },
    run: (actor, a) => core.leadStageCounts(actor, a),
  },
  {
    name: "bulk_create_drafts",
    description:
      "Write one draft per company, to its best contact (decision maker first, then verified email), from a template. Fills {{firstName}}, {{company}}, {{customLine}} and the other merge fields. Skips, and reports how many and why: no usable email, unsubscribed/bounced, excluded, already emailed or in progress (unless includeContacted), or a merge field with no value. Pass companyIds, or a list_leads-style query to take every match. submit: true also puts each draft in the approval queue. Nothing sends without an admin's approval.",
    input: {
      templateId: z.string(),
      companyIds: z.array(z.string()).max(5000).optional(),
      query: z.record(z.unknown()).optional(),
      mailboxId: z.string().optional(),
      submit: z.boolean().optional(),
      includeContacted: z.boolean().optional(),
    },
    run: async (actor, a) => {
      const r = await core.leadBulk(actor, { action: "create_drafts", ...a });
      return r;
    },
  },
  {
    name: "get_company",
    description: "Full company record: contacts, deals, notes, open tasks and recent timeline.",
    input: { id: z.string() },
    run: async (actor, a) => {
      const c = await core.getCompany(actor, String(a.id));
      const tl = await core.timeline(actor, { companyId: c.id });
      return {
        ...compactCompany(c as unknown as Record<string, unknown>),
        contacts: c.contacts.map((p) => ({
          id: p.id, name: core.contactName(p), title: p.title, email: p.email, emailStatus: p.emailStatus, emailSource: p.emailSource,
          isDecisionMaker: p.isDecisionMaker, isPrimary: p.isPrimary, phone: p.phone, unsubscribed: p.unsubscribed,
        })),
        deals: c.deals.map((d) => ({ id: d.id, title: d.title, stage: d.stage, value: d.value, nextStep: d.nextStep })),
        notes: c.notes.slice(0, 20).map((n) => ({ text: n.text, by: n.createdBy, at: n.createdAt })),
        tasks: c.tasks.filter((t) => !t.done).map((t) => ({ id: t.id, text: t.text, dueAt: t.dueAt })),
        timeline: tl.slice(0, 20).map((l) => ({ at: l.createdAt, by: l.actorName, action: l.action, entity: l.entity })),
      };
    },
  },
  {
    name: "get_contact",
    description: "Full contact record with company, deal stage, notes, tasks, emails and timeline.",
    input: { id: z.string() },
    run: async (actor, a) => {
      const c = await core.getContact(actor, String(a.id));
      const tl = await core.timeline(actor, { contactId: c.id });
      return {
        id: c.id, name: core.contactName(c), firstName: c.firstName, lastName: c.lastName, title: c.title, email: c.email,
        emailStatus: c.emailStatus, emailSource: c.emailSource, emailCheckedAt: c.emailCheckedAt, emailCheckNote: c.emailCheckNote,
        isDecisionMaker: c.isDecisionMaker, isPrimary: c.isPrimary, phone: c.phone,
        unsubscribed: c.unsubscribed, linkedinUrl: c.linkedinUrl, linkedinStatus: c.linkedinStatus,
        city: c.city, timezone: c.timezone, customLine: c.customLine,
        company: c.company ? { id: c.company.id, name: c.company.name, domain: c.company.domain, stage: c.company.deals[0]?.stage ?? null } : null,
        notes: c.notes.slice(0, 20).map((n) => ({ text: n.text, by: n.createdBy, at: n.createdAt })),
        tasks: c.tasks.filter((t) => !t.done).map((t) => ({ id: t.id, text: t.text, dueAt: t.dueAt })),
        emails: c.emails.map((e) => ({ id: e.id, subject: e.subject, status: e.status, at: e.updatedAt })),
        timeline: tl.slice(0, 20).map((l) => ({ at: l.createdAt, by: l.actorName, action: l.action, entity: l.entity })),
      };
    },
  },
  {
    name: "create_lead",
    description:
      "Add a company (deduped by domain, or by exact name when there's no domain: an existing company is reused) with an optional main contact. To add more people to a company that already exists, use add_contact. A new company gets a deal in the 'new' stage. Fails with a conflict if the contact email already exists.",
    input: { company: z.object(companyShape), contact: z.object(contactShape).optional() },
    run: async (actor, a) => {
      const r = await core.createLead(actor, { company: a.company, contact: a.contact });
      return { companyId: r.company.id, companyCreated: r.companyCreated, contactId: r.contact?.id ?? null, dealId: r.deal?.id ?? null };
    },
  },
  {
    name: "update_lead",
    description: "Edit a company and/or a contact. Pass only the fields to change.",
    input: {
      companyId: z.string().optional(),
      company: z.object(companyShape).partial().optional(),
      contactId: z.string().optional(),
      contact: z.object({ ...contactShape, unsubscribed: z.boolean().optional() }).partial().optional(),
    },
    run: async (actor, a) => {
      const out: Record<string, unknown> = {};
      if (a.companyId && a.company) out.company = compactCompany((await core.updateCompany(actor, String(a.companyId), a.company)) as unknown as Record<string, unknown>);
      if (a.contactId && a.contact) out.contact = await core.updateContact(actor, String(a.contactId), a.contact);
      if (!Object.keys(out).length) throw new core.AppError("bad_request", "Pass companyId+company and/or contactId+contact");
      return out;
    },
  },
  {
    name: "set_fit_scores",
    description:
      "Set the fit score (0-100, or null to clear) on up to 500 existing companies in one call, matched by companyId or domain. Use it to score leads after research; search_leads can then sort by fitScore. Optional reason is kept in the activity log. Returns updated, unchanged and notFound.",
    input: {
      items: z
        .array(
          z.object({
            companyId: z.string().optional(),
            domain: z.string().optional(),
            fitScore: z.number().int().min(0).max(100).nullable(),
            reason: z.string().max(500).optional(),
          }),
        )
        .min(1)
        .max(500),
    },
    run: (actor, a) => core.setFitScores(actor, a.items),
  },
  {
    name: "bulk_import",
    description:
      "Import up to 5,000 leads. Each row: companyName, domain or website (optional), segment, country, city, size, teamSize, companyPhone, sharedEmail, companyLinkedinUrl, platform, outsourcingSignal, competitor (yes/no), fitScore, source, tags, firstName, lastName (or fullName), title, email, emailSource, decisionMaker (yes/no), phone, linkedinUrl, customLine. Dedupes companies by domain (by name when there's no domain) and contacts by email; returns counts and per-row errors.",
    input: {
      rows: z.array(z.record(z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))).max(5000),
      source: z.string().optional(),
    },
    run: (actor, a) => core.bulkImport(actor, a.rows as unknown[], { source: a.source as string | undefined }),
  },
  {
    name: "add_contact",
    description:
      "Add a person to a company that already exists, e.g. a second decision-maker. Fails with a conflict (and the existing contact's id) if the email is already in the CRM. Get companyId from search_leads or get_company.",
    input: { companyId: z.string(), ...contactShape },
    run: async (actor, a) => {
      const { companyId, ...fields } = a as Record<string, unknown>;
      const c = await core.createContact(actor, { ...fields, companyId });
      return { contactId: c.id, name: core.contactName(c), email: c.email, isDecisionMaker: c.isDecisionMaker, isPrimary: c.isPrimary };
    },
  },
  {
    name: "verify_email",
    description: "Check a contact's email address now with the verification service set up in Settings (MillionVerifier or ZeroBounce). Invalid addresses are blocked and their sequences stop. Emails are also checked automatically when an admin approves them.",
    input: { contactId: z.string() },
    run: (actor, a) => core.verifyContactEmail(actor, String(a.contactId)),
  },
  {
    name: "add_note",
    description: "Log research or context on a contact, company or deal.",
    input: { text: z.string(), contactId: z.string().optional(), companyId: z.string().optional(), dealId: z.string().optional() },
    run: async (actor, a) => {
      const n = await core.addNote(actor, a);
      return { id: n.id };
    },
  },
  {
    name: "create_task",
    description: "Create a follow-up task with an optional due date (ISO 8601) on a contact, company or deal.",
    input: { text: z.string(), dueAt: z.string().optional(), contactId: z.string().optional(), companyId: z.string().optional(), dealId: z.string().optional() },
    run: async (actor, a) => {
      const t = await core.createTask(actor, a);
      return { id: t.id, dueAt: t.dueAt };
    },
  },
  {
    name: "move_deal_stage",
    description: `Move a deal to a pipeline stage: ${core.STAGES.join(", ")}. Get deal ids from search_leads or get_company. When moving to lost, give lostReason. Sending an email, a reply and research marked done move deals on their own.`,
    input: { dealId: z.string(), stage, lostReason: z.enum(core.LOST_REASONS).optional() },
    run: async (actor, a) => {
      const d = await core.moveDealStage(actor, String(a.dealId), String(a.stage), undefined, a.lostReason as string | undefined);
      return { id: d.id, stage: d.stage, lostReason: d.lostReason };
    },
  },
  {
    name: "get_stats",
    description: "Pipeline counts by stage, companies by segment, contact email statuses, open/overdue tasks, email drafts by status, pending approvals.",
    input: {},
    run: (actor) => core.getStats(actor),
  },
  {
    name: "list_templates",
    description: "Email templates and snippets with their merge fields. Use a templateId with draft_email.",
    input: { kind: z.enum(["email", "snippet"]).optional() },
    run: async (actor, a) => {
      const ts = await core.listTemplates(actor, a.kind as "email" | "snippet" | undefined);
      return {
        mergeFields: core.MERGE_FIELDS.map((f) => `{{${f.key}}}`),
        fallbackSyntax: "{{first_name|there}}",
        templates: ts.map((t) => ({ id: t.id, name: t.name, kind: t.kind, version: t.version, subject: t.subject, body: core.htmlToText(t.bodyHtml) })),
      };
    },
  },
  {
    name: "draft_email",
    description:
      "Write an email to a contact and submit it to the admin approval queue. Nothing is sent: an admin reviews, edits, approves or rejects it in the web app. Use merge fields like {{first_name|there}} and {{company}}. Body is HTML (<p>, <a>, <ul>, <strong>) or plain text with mode 'plain'. The unsubscribe line, business address and signature are added automatically, so don't write them. If pre-send checks fail (e.g. the contact is unsubscribed, an empty merge field, a broken link) you get the failures back and the draft stays saved so you can fix it with the returned draftId.",
    input: {
      contactId: z.string(),
      subject: z.string().optional().describe("Leave empty to use the template's subject"),
      body: z.string().optional().describe("Leave empty to use the template's body"),
      mode: z.enum(["rich", "plain"]).optional(),
      templateId: z.string().optional(),
      mailboxId: z.string().optional(),
      draftId: z.string().optional().describe("Pass to revise an existing draft (draft or rejected) instead of creating a new one"),
      inReplyToId: z.string().optional().describe("Message id from list_inbox/get_thread when this is a reply; threads it correctly"),
      preferredSendAt: z.string().optional().describe("Earliest time you'd like it to go, ISO 8601. The server still applies business hours in the recipient's zone, caps and spacing; the admin can change it."),
    },
    run: async (actor, a) => {
      let draftId = a.draftId as string | undefined;
      const fields = {
        ...(a.subject !== undefined ? { subject: a.subject } : {}),
        ...(a.body !== undefined ? { bodyHtml: a.body } : {}),
        ...(a.mode ? { mode: a.mode } : {}),
        ...(a.mailboxId ? { mailboxId: a.mailboxId } : {}),
        ...(a.preferredSendAt ? { scheduledAt: a.preferredSendAt } : {}),
      };
      if (draftId) await core.updateDraft(actor, draftId, fields);
      else {
        const d = await core.createDraft(actor, { contactId: a.contactId, templateId: a.templateId, inReplyToId: a.inReplyToId, isCold: !a.inReplyToId, mode: (a.mode as string) ?? (a.inReplyToId ? "plain" : "rich"), ...fields });
        draftId = d.id;
      }
      try {
        const r = await core.submitDraft(actor, draftId);
        return {
          draftId,
          approvalId: r.approvalId,
          status: "pending_approval",
          warnings: r.checks.filter((c) => c.level === "warning").map((c) => c.message),
        };
      } catch (e) {
        if (e instanceof core.AppError && e.code === "rule_violation") {
          const checks = ((e.details as { checks?: core.Check[] })?.checks ?? []).filter((c) => c.level !== "ok");
          return { draftId, status: "draft", submitted: false, reason: e.message, problems: checks.map((c) => `${c.level}: ${c.message}`) };
        }
        throw e;
      }
    },
  },
  {
    name: "update_draft",
    description:
      "Fix an email you drafted: change the subject and/or body (or the mailbox or mode). Works on drafts, rejected drafts and your own drafts that are waiting for approval: those are taken out of the queue, edited, and by default submitted again, so the admin sees the new version. Pass only what changes. Sent or scheduled emails can't be edited.",
    input: {
      draftId: z.string(),
      subject: z.string().optional(),
      body: z.string().optional().describe("The full new body (HTML, or plain text with mode 'plain'). Replaces the old body."),
      mode: z.enum(["rich", "plain"]).optional(),
      mailboxId: z.string().optional(),
      resubmit: z.boolean().optional().describe("Default true: send it back to the approval queue after the edit"),
    },
    run: async (actor, a) => {
      const id = String(a.draftId);
      const fields = {
        ...(a.subject !== undefined ? { subject: a.subject } : {}),
        ...(a.body !== undefined ? { bodyHtml: a.body } : {}),
        ...(a.mode ? { mode: a.mode } : {}),
        ...(a.mailboxId ? { mailboxId: a.mailboxId } : {}),
      };
      if (!Object.keys(fields).length) throw new core.AppError("bad_request", "Pass a subject, body, mode or mailboxId to change");
      const after = await core.updateDraft(actor, id, fields);
      if (a.resubmit === false) return { draftId: id, status: after.status, subject: after.subject };
      try {
        const r = await core.submitDraft(actor, id);
        return { draftId: id, status: "pending_approval", approvalId: r.approvalId, subject: after.subject, warnings: r.checks.filter((c) => c.level === "warning").map((c) => c.message) };
      } catch (e) {
        if (e instanceof core.AppError && e.code === "rule_violation") {
          const checks = ((e.details as { checks?: core.Check[] })?.checks ?? []).filter((c) => c.level !== "ok");
          return { draftId: id, status: "draft", submitted: false, reason: e.message, problems: checks.map((c) => `${c.level}: ${c.message}`) };
        }
        throw e;
      }
    },
  },
  {
    name: "get_draft",
    description: "Read one of your drafts: subject, body, status, the admin's rejection comment if any, and its checks.",
    input: { draftId: z.string() },
    run: async (actor, a) => {
      const d = await core.getDraft(actor, String(a.draftId));
      return {
        id: d.id, status: d.status, subject: d.subject, body: d.bodyHtml, mode: d.mode, contactId: d.contactId, mailboxId: d.mailboxId,
        rejectionComment: d.rejectionComment, scheduledAt: d.scheduledAt, checks: ((d.checks as unknown as core.Check[] | null) ?? []).filter((c) => c.level !== "ok"),
      };
    },
  },
  {
    name: "send_email",
    description:
      "Ask for an existing draft (from draft_email) to be sent. Never sends directly: it goes to the admin's approval queue, and once approved the server schedules it inside the recipient's business hours in their time zone, within the mailbox's daily cap and sending window. Optionally give a preferred earliest time. Returns an approvalId to check with get_approval_status.",
    input: {
      draftId: z.string(),
      preferredSendAt: z.string().optional().describe("ISO 8601, e.g. 2027-01-12T10:00:00+00:00"),
    },
    run: (actor, a) => core.requestSend(actor, String(a.draftId), { preferredAt: (a.preferredSendAt as string | undefined) ?? null }),
  },
  {
    name: "preview_send_time",
    description: "See when a draft would go out if approved now, without changing anything: the instant, the recipient's local time and zone, and what pushed it later (business hours, cap, spacing).",
    input: { draftId: z.string(), notBefore: z.string().optional().describe("ISO 8601") },
    run: (actor, a) => core.previewSchedule(actor, String(a.draftId), { mode: "slot", at: (a.notBefore as string | undefined) ?? null }),
  },
  {
    name: "get_schedule",
    description: "What's queued to send over the next days, per mailbox, with each day's cap and usage, plus failed emails.",
    input: { days: z.number().int().min(1).max(30).optional() },
    run: async (actor, a) => {
      const s = await core.scheduleOverview(actor, { days: (a.days as number | undefined) ?? 7 });
      return { timezone: s.timezone, mailboxes: s.mailboxes, emails: s.emails.map((e) => ({ id: e.id, status: e.status, at: e.at, recipientLocal: e.recipientLocal, to: e.contactName, company: e.company, subject: e.subject, step: e.stepNo, error: e.lastError })) };
    },
  },
  {
    name: "list_sequences",
    description: "List email sequences with their steps (delay in days, preferred send time) and how many contacts are active, replied, completed or stopped.",
    input: {},
    run: async (actor) => (await core.listSequences(actor)).map((s) => ({ id: s.id, name: s.name, status: s.status, mailboxId: s.mailboxId, steps: s.steps.map((st) => ({ step: st.stepNo, delayDays: st.delayDays, sendTime: st.sendTime, subject: st.subject || "(threaded reply)" })), stats: s.stats })),
  },
  {
    name: "enroll_in_sequence",
    description: "Ask to enroll contacts in a sequence. Never enrolls directly: creates an approval request for the admin. Unsubscribed, bounced and already-enrolled contacts are skipped when it's approved. Each step's email also goes through the approval queue before it is sent.",
    input: {
      sequenceId: z.string(),
      contactIds: z.array(z.string()).min(1).max(500),
      startAt: z.string().optional().describe("Earliest time for step 1, ISO 8601"),
      mailboxId: z.string().optional(),
    },
    run: (actor, a) => core.enrollContacts(actor, a),
  },
  {
    name: "list_inbox",
    description: "Replies and bounces from leads, newest first, with the rule-based classification (interested, not_now, not_interested, unsubscribe, out_of_office, bounce, other).",
    input: {
      classification: z.enum(core.CLASSIFICATIONS).optional(),
      unread: z.boolean().optional(),
      contactId: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    run: (actor, a) => core.listInbox(actor, a),
  },
  {
    name: "get_thread",
    description: "The full conversation for a message: every email sent and received in that thread, plus the contact.",
    input: { messageId: z.string() },
    run: async (actor, a) => {
      const t = await core.getThread(actor, String(a.messageId));
      return {
        contact: t.contact ? { id: t.contact.id, name: [t.contact.firstName, t.contact.lastName].filter(Boolean).join(" "), email: t.contact.email, company: t.contact.company?.name } : null,
        messages: t.messages.map((m) => ({ id: m.id, direction: m.direction, at: m.at, subject: m.subject, from: m.from, classification: m.classification, text: (m.text ?? "").slice(0, 4000) })),
        pendingReplies: t.pendingReplies,
      };
    },
  },
  {
    name: "classify_reply",
    description: "Set the intent of a reply. Tagging 'unsubscribe' also unsubscribes the contact and stops their sequences.",
    input: { messageId: z.string(), classification: z.enum(core.CLASSIFICATIONS) },
    run: async (actor, a) => {
      const m = await core.classifyReply(actor, String(a.messageId), String(a.classification));
      return { id: m.id, classification: m.classification };
    },
  },
  {
    name: "get_approval_status",
    description: "Check an approval request (from draft_email or delete_records): pending, approved or rejected, with the admin's comment.",
    input: { approvalId: z.string() },
    run: (actor, a) => core.getApprovalStatus(actor, String(a.approvalId)),
  },
  {
    name: "delete_records",
    description: "Request deletion of companies, contacts or deals. Never deletes directly: creates an approval request for the admin and returns its id. Deletes are soft.",
    input: { entity: z.enum(["company", "contact", "deal"]), ids: z.array(z.string()).min(1) },
    run: async (actor, a) => {
      const r = await core.requestDelete(actor, a.entity as "company" | "contact" | "deal", a.ids as string[]);
      return { approvalId: r.id, status: r.status };
    },
  },
];

export async function callTool(actor: Actor, name: string, args: Record<string, unknown>) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`Unknown tool ${name}`);
  const parsed = z.object(t.input).parse(args);
  return t.run(actor, parsed);
}
