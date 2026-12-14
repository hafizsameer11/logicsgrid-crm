import { attachFollowUps } from "./followups";
import type { DraftStatus, Prisma } from "@prisma/client";
import { diffWords } from "diff";
import { prisma, type Tx } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { draftInput, draftUpdate, pageInput, type Page, type PageInput } from "../validation";
import { renderEmail, htmlToText } from "../email/render";
import { checkLinksReachable, hasErrors, runStaticChecks, type Check } from "../email/checks";
import { buildMime, sendViaSmtp } from "../email/mailer";
import { getSettings } from "./settings";
import { mailboxCredentials } from "./mailboxes";
import { lockMailbox, planSend, type ScheduleInput } from "./scheduling";
import { hhmm } from "../email/timezone";
import { templateVersion } from "./templates";
import { ensureSendable } from "./verify";

const EDITABLE: DraftStatus[] = ["draft", "rejected"];

const draftInclude = {
  contact: { include: { company: true } },
  mailbox: { select: { id: true, address: true, fromName: true, signatureHtml: true, dailyCap: true } },
  template: { select: { id: true, name: true, version: true } },
  inReplyTo: { select: { id: true, subject: true, messageIdHeader: true, references: true } },
} satisfies Prisma.EmailDraftInclude;

type DraftWithRelations = Prisma.EmailDraftGetPayload<{ include: typeof draftInclude }>;

function isAuthor(actor: Actor, d: { authorType: string; authorId: string | null }) {
  return d.authorType === actor.type && d.authorId === actor.id;
}

async function addVersion(
  tx: Tx,
  draftId: string,
  actor: Actor,
  event: string,
  content: { subject: string; bodyHtml: string },
  comment?: string,
) {
  const last = await tx.emailVersion.findFirst({ where: { draftId }, orderBy: { version: "desc" }, select: { version: true } });
  await tx.emailVersion.create({
    data: {
      draftId,
      version: (last?.version ?? 0) + 1,
      subject: content.subject,
      bodyHtml: content.bodyHtml,
      event,
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      comment,
    },
  });
}

async function loadDraft(id: string): Promise<DraftWithRelations> {
  const d = await prisma.emailDraft.findFirst({ where: { id, deletedAt: null }, include: draftInclude });
  if (!d) notFound("Email");
  return d;
}

/* ---------------- render + checks ---------------- */

export async function renderDraft(d: Pick<DraftWithRelations, "subject" | "bodyHtml" | "mode" | "isCold" | "contact" | "mailbox" | "inReplyTo">) {
  const settings = await getSettings();
  return renderEmail({
    subject: d.subject,
    bodyHtml: d.bodyHtml,
    mode: d.mode,
    isCold: d.isCold,
    contact: d.contact,
    mailbox: d.mailbox,
    settings,
    inReplyTo: d.inReplyTo,
  });
}

export async function checkDraft(d: DraftWithRelations, opts: { network?: boolean } = {}) {
  const rendered = await renderDraft(d);
  const checks: Check[] = runStaticChecks(rendered, d.contact, { isCold: d.isCold, hasMailbox: !!d.mailboxId });
  if (opts.network) checks.push(...(await checkLinksReachable(rendered.innerHtml, [rendered.unsubscribeUrl])));
  return { rendered, checks };
}

/** Preview arbitrary (unsaved) content against a real contact. */
export async function previewEmail(
  actor: Actor,
  input: { contactId: string; mailboxId?: string | null; subject: string; bodyHtml: string; mode?: "rich" | "plain"; isCold?: boolean; network?: boolean },
) {
  requireScope(actor, "read");
  const contact = await prisma.contact.findFirst({ where: { id: input.contactId, deletedAt: null }, include: { company: true } });
  if (!contact) notFound("Contact");
  const mailbox = input.mailboxId
    ? await prisma.mailbox.findUnique({ where: { id: input.mailboxId }, select: { id: true, address: true, fromName: true, signatureHtml: true, dailyCap: true } })
    : null;
  const fake = {
    subject: input.subject,
    bodyHtml: input.bodyHtml,
    mode: input.mode ?? "rich",
    isCold: input.isCold ?? true,
    contact,
    mailbox,
    mailboxId: mailbox?.id ?? null,
    inReplyTo: null,
  } as unknown as DraftWithRelations;
  const { rendered, checks } = await checkDraft(fake, { network: input.network });
  return { subject: rendered.subject, html: rendered.html, innerHtml: rendered.innerHtml, text: rendered.text, headers: rendered.headers, checks };
}

/* ---------------- CRUD ---------------- */

export async function createDraft(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = draftInput.parse(input);
  const contact = await prisma.contact.findFirst({ where: { id: data.contactId, deletedAt: null } });
  if (!contact) notFound("Contact");
  let { subject, bodyHtml, mode } = data;
  let templateVersionNo: number | null = null;
  if (data.templateId) {
    const t = await prisma.template.findFirst({ where: { id: data.templateId, deletedAt: null } });
    if (!t) notFound("Template");
    templateVersionNo = t.version;
    if (!subject) subject = t.subject;
    if (!bodyHtml) {
      bodyHtml = t.bodyHtml;
      mode = t.mode;
    }
  }
  let mailboxId = data.mailboxId ?? null;
  if (data.inReplyToId) {
    const orig = await prisma.message.findUnique({ where: { id: data.inReplyToId } });
    if (!orig) notFound("Message being replied to");
    if (!subject) subject = /^re:/i.test(orig.subject) ? orig.subject : `Re: ${orig.subject}`;
    if (!mailboxId) mailboxId = orig.mailboxId;
  }
  if (!mailboxId) {
    const first = await prisma.mailbox.findFirst({ where: { active: true }, orderBy: { createdAt: "asc" } });
    mailboxId = first?.id ?? null;
  }
  return prisma.$transaction(async (tx) => {
    const d = await tx.emailDraft.create({
      data: {
        contactId: data.contactId,
        mailboxId,
        templateId: data.templateId ?? null,
        templateVersion: templateVersionNo,
        subject,
        bodyHtml,
        mode,
        isCold: data.isCold,
        inReplyToId: data.inReplyToId ?? null,
        scheduledAt: data.scheduledAt ?? null,
        status: "draft",
        authorType: actor.type,
        authorId: actor.id,
        authorName: actor.name,
      },
    });
    await addVersion(tx, d.id, actor, "created", d);
    await logActivity(tx, actor, "create", "email", d.id, null, { subject: d.subject, contactId: d.contactId });
    return d;
  });
}

type DraftListOpts = { status?: DraftStatus; mine?: boolean; contactId?: string };

function draftListWhere(actor: Actor, opts: DraftListOpts) {
  const where: Prisma.EmailDraftWhereInput = { deletedAt: null, status: opts.status, contactId: opts.contactId };
  // members and Claude only see their own drafts
  if (opts.mine || actor.role !== "admin") Object.assign(where, { authorType: actor.type, authorId: actor.id });
  return where;
}
const draftListInclude = {
  contact: { select: { id: true, firstName: true, lastName: true, email: true, company: { select: { name: true } } } },
  mailbox: { select: { address: true } },
} satisfies Prisma.EmailDraftInclude;

export async function listDrafts(actor: Actor, opts: DraftListOpts = {}) {
  requireScope(actor, "read");
  return prisma.emailDraft.findMany({ where: draftListWhere(actor, opts), orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 500, include: draftListInclude });
}

/** One page of drafts. The id tie-break keeps pages stable when many rows share an updatedAt. */
export async function listDraftsPage(actor: Actor, opts: DraftListOpts & PageInput = {}) {
  requireScope(actor, "read");
  const { limit, offset } = pageInput.parse(opts);
  const where = draftListWhere(actor, opts);
  const [items, total] = await Promise.all([
    prisma.emailDraft.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit, skip: offset, include: draftListInclude }),
    prisma.emailDraft.count({ where }),
  ]);
  return { items, total, limit, offset } satisfies Page<(typeof items)[number]>;
}

export async function getDraft(actor: Actor, id: string) {
  requireScope(actor, "read");
  const d = await loadDraft(id);
  if (actor.role !== "admin" && !isAuthor(actor, d)) throw new AppError("forbidden", "You can only open your own drafts");
  const versions = await prisma.emailVersion.findMany({ where: { draftId: id }, orderBy: { version: "asc" } });
  return { ...d, versions };
}

export async function updateDraft(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const data = draftUpdate.parse(input);
  const d = await loadDraft(id);
  const isAdmin = actor.role === "admin" && actor.type === "user";
  const adminEditingQueue = isAdmin && d.status === "pending_approval";
  // the author may pull their own email back out of the queue to fix it; it then needs submitting again
  const authorWithdrawing = !isAdmin && isAuthor(actor, d) && d.status === "pending_approval";
  if (!EDITABLE.includes(d.status) && !adminEditingQueue && !authorWithdrawing) {
    throw new AppError("rule_violation", `This email is ${d.status.replace("_", " ")} and can't be edited`);
  }
  if (!isAuthor(actor, d) && !isAdmin) {
    throw new AppError("forbidden", "You can only edit your own drafts");
  }
  return prisma.$transaction(async (tx) => {
    if (authorWithdrawing) {
      await tx.approval.updateMany({
        where: { action: "send_email", status: "pending", payload: { path: ["draftId"], equals: id } },
        data: { status: "rejected", comment: `Withdrawn by ${actor.name} to edit`, decidedAt: new Date() },
      });
    }
    const after = await tx.emailDraft.update({
      where: { id },
      data: {
        ...data,
        // editing a rejected email returns it to draft; so does the author editing one in the queue
        status: d.status === "rejected" || authorWithdrawing ? "draft" : d.status,
      },
    });
    if (after.subject !== d.subject || after.bodyHtml !== d.bodyHtml) await addVersion(tx, id, actor, "edited", after);
    await logActivity(tx, actor, "update", "email", id, { subject: d.subject, status: d.status }, { subject: after.subject, status: after.status });
    return after;
  });
}

export async function deleteDraft(actor: Actor, id: string) {
  requireScope(actor, "write");
  const d = await loadDraft(id);
  if (!isAuthor(actor, d) && !(actor.role === "admin" && actor.type === "user")) throw new AppError("forbidden", "Not your draft");
  if (["sent", "scheduled", "sending"].includes(d.status)) throw new AppError("rule_violation", `A ${d.status} email can't be deleted`);
  return prisma.$transaction(async (tx) => {
    await tx.emailDraft.update({ where: { id }, data: { deletedAt: new Date() } });
    await tx.approval.updateMany({
      where: { action: "send_email", status: "pending", payload: { path: ["draftId"], equals: id } },
      data: { status: "rejected", comment: "Draft deleted", decidedAt: new Date() },
    });
    await logActivity(tx, actor, "delete", "email", id, { subject: d.subject }, null);
  });
}

/* ---------------- lifecycle ---------------- */

/** draft -> pending_approval. Runs pre-send checks; any error blocks submission. */
export async function submitDraft(actor: Actor, id: string) {
  requireScope(actor, "write");
  const d = await loadDraft(id);
  if (!isAuthor(actor, d) && !(actor.role === "admin" && actor.type === "user")) throw new AppError("forbidden", "Not your draft");
  if (!EDITABLE.includes(d.status)) throw new AppError("rule_violation", `This email is already ${d.status.replace("_", " ")}`);
  const { checks } = await checkDraft(d, { network: true });
  if (hasErrors(checks)) {
    await prisma.emailDraft.update({ where: { id }, data: { checks: checks as unknown as Prisma.InputJsonValue } });
    throw new AppError("rule_violation", "Pre-send checks failed", { checks });
  }
  return prisma.$transaction(async (tx) => {
    const after = await tx.emailDraft.update({
      where: { id },
      data: { status: "pending_approval", checks: checks as unknown as Prisma.InputJsonValue, rejectionComment: null },
    });
    const approval = await tx.approval.create({
      data: {
        requestedBy: actor.type,
        requesterId: actor.id,
        requesterName: actor.name,
        action: "send_email",
        payload: { draftId: id, to: d.contact.email, subject: d.subject },
      },
    });
    await addVersion(tx, id, actor, "submitted", after);
    await logActivity(tx, actor, "submit", "email", id, { status: d.status }, { status: after.status, approvalId: approval.id });
    return { draft: after, approvalId: approval.id, checks };
  });
}

/**
 * Admin approves and the email goes on the schedule.
 *  - mode "slot" (default): the next time the rules allow, not before `at` if given.
 *    Rules: the mailbox's sending window and days, the recipient's business hours in
 *    their own time zone, the daily cap with warm-up, and spacing between sends.
 *  - mode "exact": precisely `at`, refused (with the next allowed time) if it breaks a hard rule.
 * The worker sends it when it is due.
 */
export type ApproveOptions = ScheduleInput & {
  scheduledAt?: Date | string | null;
  /** queue the follow-up sequence (day 3, day 7) after this email; default from settings for a first cold email */
  followUps?: boolean;
  followUpSequenceId?: string | null;
};

export async function approveDraft(actor: Actor, id: string, opts: ApproveOptions = {}) {
  requireAdmin(actor, "approve emails");
  const d = await loadDraft(id);
  if (!["pending_approval", "draft", "rejected"].includes(d.status)) {
    throw new AppError("rule_violation", `This email is ${d.status.replace("_", " ")}; nothing to approve`);
  }
  await ensureSendable(actor, d.contactId);
  const { checks } = await checkDraft(await loadDraft(id));
  if (hasErrors(checks)) throw new AppError("rule_violation", "Pre-send checks failed", { checks });
  const input: ScheduleInput = {
    mode: opts.mode ?? "slot",
    at: opts.at ?? (opts.scheduledAt ? new Date(opts.scheduledAt).toISOString() : null),
    timezone: opts.timezone,
    preset: opts.preset,
    weekdaysOnly: opts.weekdaysOnly,
  };
  const preferredMinute = d.stepNo && d.enrollmentId ? await stepPreferredMinute(d.enrollmentId, d.stepNo) : null;
  const result = await prisma.$transaction(async (tx) => {
    await lockMailbox(tx, d.mailboxId!);
    const plan = await planSend(tx, d, input, { preferredMinute });
    const after = await tx.emailDraft.update({
      where: { id },
      data: {
        status: "scheduled",
        scheduledAt: plan.at,
        scheduleMode: plan.mode,
        approvedAt: new Date(),
        approvedById: actor.id,
        checks: checks as unknown as Prisma.InputJsonValue,
        rejectionComment: null,
        lastError: null,
      },
    });
    await tx.approval.updateMany({
      where: { action: "send_email", status: "pending", payload: { path: ["draftId"], equals: id } },
      data: { status: "approved", decidedById: actor.id, decidedAt: new Date(), comment: opts.comment, result: { scheduledAt: plan.at.toISOString() } },
    });
    await addVersion(tx, id, actor, "scheduled", after, opts.comment ?? `Scheduled for ${plan.recipientLocal} recipient time`);
    await logActivity(tx, actor, "approve_schedule", "email", id, { status: d.status }, { status: "scheduled", scheduledAt: plan.at, mode: plan.mode, notes: plan.notes });
    return Object.assign(after, { plan });
  });
  // follow-ups for a first cold email (not a reply, not already a sequence step, not a test send)
  let followUps: { added: boolean; reason?: string } | null = null;
  const firstColdEmail = d.isCold && !d.enrollmentId && !d.inReplyToId && result.scheduleMode !== "now";
  const wantFollowUps = opts.followUps ?? (await getSettings()).followUpsByDefault === "true";
  if (firstColdEmail && wantFollowUps) followUps = await attachFollowUps(actor, id, opts.followUpSequenceId);
  return Object.assign(result, { followUps });
}

async function stepPreferredMinute(enrollmentId: string, stepNo: number) {
  const e = await prisma.enrollment.findUnique({ where: { id: enrollmentId }, select: { sequenceId: true } });
  if (!e) return null;
  const step = await prisma.sequenceStep.findUnique({ where: { sequenceId_stepNo: { sequenceId: e.sequenceId, stepNo } }, select: { sendTime: true } });
  return step?.sendTime ? hhmm(step.sendTime) : null;
}

export async function rejectDraft(actor: Actor, id: string, comment: string) {
  requireAdmin(actor, "reject emails");
  if (!comment?.trim()) throw new AppError("bad_request", "Add a comment so the author knows what to change");
  const d = await loadDraft(id);
  if (d.status !== "pending_approval") throw new AppError("rule_violation", "Only emails waiting for approval can be rejected");
  return prisma.$transaction(async (tx) => {
    const after = await tx.emailDraft.update({ where: { id }, data: { status: "rejected", rejectionComment: comment.trim() } });
    await tx.approval.updateMany({
      where: { action: "send_email", status: "pending", payload: { path: ["draftId"], equals: id } },
      data: { status: "rejected", decidedById: actor.id, decidedAt: new Date(), comment: comment.trim() },
    });
    await addVersion(tx, id, actor, "rejected", after, comment.trim());
    await logActivity(tx, actor, "reject", "email", id, { status: d.status }, { status: "rejected", comment });
    return after;
  });
}

export type BulkApproveOptions = ApproveOptions & {
  /**
   * Spread the emails evenly over these local dates (YYYY-MM-DD, recipient's time), e.g. Mon, Tue, Wed.
   * Each email gets the first allowed time on its day; the daily cap and spacing still apply, so an
   * over-full day spills into the next allowed time.
   */
  spreadDays?: string[];
  /**
   * "weekdays": fill each weekday up to the mailbox's daily limit (with warm-up), starting next weekday
   * morning in each recipient's zone, then spill into the following weekday.
   */
  spread?: "weekdays" | null;
};

/** The scheduling choice for email i of n in a batch. */
function batchOptions(i: number, n: number, opts: BulkApproveOptions): ApproveOptions {
  const { spreadDays, spread, ...base } = opts;
  const days = (spreadDays ?? []).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
  if (spread === "weekdays") return { ...base, mode: "slot", preset: "next_weekday_morning", weekdaysOnly: true, at: null };
  if (days.length) return { ...base, preset: null, mode: "slot", at: `${days[Math.floor((i * days.length) / n)]}T09:00`, timezone: "recipient" };
  return base;
}

/** Approve many; each is checked on its own and failures are reported, not hidden. */
export async function bulkApprove(actor: Actor, ids: string[], opts: BulkApproveOptions = {}) {
  requireAdmin(actor, "approve emails");
  const results: { id: string; ok: boolean; error?: string; scheduledAt?: Date | null; followUps?: string | null }[] = [];
  for (const [i, id] of ids.entries()) {
    try {
      const r = await approveDraft(actor, id, batchOptions(i, ids.length, opts));
      results.push({ id, ok: true, scheduledAt: r.scheduledAt, followUps: r.followUps ? (r.followUps.added ? "added" : r.followUps.reason ?? null) : null });
    } catch (e) {
      results.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

/**
 * Dry run of bulkApprove: when each email would go out, in order, with nothing saved. Emails earlier in the
 * batch take their slots first, so caps and spacing show exactly as they will apply. Emails that would fail
 * checks are listed with the reason.
 */
export async function previewBulkApprove(actor: Actor, ids: string[], opts: BulkApproveOptions = {}) {
  requireAdmin(actor, "approve emails");
  const taken = new Map<string, Date[]>();
  const rows: { id: string; to: string | null; company: string | null; mailbox: string | null; at?: Date; recipientLocal?: string; recipientTimezone?: string; mailboxLocal?: string; error?: string }[] = [];
  for (const [i, id] of ids.entries()) {
    const d = await prisma.emailDraft.findFirst({ where: { id, deletedAt: null }, include: draftInclude });
    if (!d) { rows.push({ id, to: null, company: null, mailbox: null, error: "Email not found" }); continue; }
    const base = { id, to: d.contact.email, company: d.contact.company?.name ?? null, mailbox: d.mailbox?.address ?? null };
    try {
      if (!["pending_approval", "draft", "rejected"].includes(d.status)) throw new AppError("rule_violation", `already ${d.status.replace("_", " ")}`);
      if (d.contact.unsubscribed) throw new AppError("rule_violation", "contact unsubscribed");
      if (d.contact.emailStatus === "bounced" || d.contact.emailStatus === "invalid") throw new AppError("rule_violation", `email ${d.contact.emailStatus}`);
      const o = batchOptions(i, ids.length, opts);
      const input: ScheduleInput = { mode: o.mode ?? "slot", at: o.at ?? null, timezone: o.timezone, preset: o.preset, weekdaysOnly: o.weekdaysOnly };
      const preferredMinute = d.stepNo && d.enrollmentId ? await stepPreferredMinute(d.enrollmentId, d.stepNo) : null;
      const plan = await planSend(prisma, d, input, { preferredMinute, extraBusy: taken.get(d.mailboxId!) ?? [] });
      taken.set(d.mailboxId!, [...(taken.get(d.mailboxId!) ?? []), plan.at]);
      rows.push({ ...base, at: plan.at, recipientLocal: plan.recipientLocal, recipientTimezone: plan.recipientTimezone, mailboxLocal: plan.mailboxLocal });
    } catch (e) {
      rows.push({ ...base, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return rows;
}

export async function approvalQueue(actor: Actor) {
  requireAdmin(actor, "see the approval queue");
  const drafts = await prisma.emailDraft.findMany({
    where: { deletedAt: null, status: "pending_approval" },
    orderBy: { updatedAt: "asc" },
    include: draftInclude,
  });
  return drafts.map((d) => ({
    id: d.id,
    subject: d.subject,
    to: d.contact.email,
    contactName: [d.contact.firstName, d.contact.lastName].filter(Boolean).join(" ") || d.contact.email,
    company: d.contact.company?.name ?? null,
    mailbox: d.mailbox?.address ?? null,
    authorType: d.authorType,
    authorName: d.authorName,
    scheduledAt: d.scheduledAt,
    checks: (d.checks as unknown as Check[] | null) ?? [],
    updatedAt: d.updatedAt,
    templateName: d.template?.name ?? null,
  }));
}

/** Word diff of the draft against the template version it started from (for reviewing Claude's edits). */
export async function diffAgainstTemplate(actor: Actor, id: string) {
  requireScope(actor, "read");
  const d = await loadDraft(id);
  if (!d.templateId || !d.templateVersion) return null;
  const tv = await templateVersion(d.templateId, d.templateVersion);
  if (!tv) return null;
  return {
    templateName: d.template?.name,
    templateVersion: d.templateVersion,
    subject: diffWords(tv.subject, d.subject),
    body: diffWords(htmlToText(tv.bodyHtml), htmlToText(d.bodyHtml)),
  };
}

/** Send a test copy to the signed-in person's own address through the draft's mailbox. People only. */
export async function sendTestToSelf(actor: Actor, id: string, toAddress: string, opts: { prefix?: boolean } = {}) {
  requireScope(actor, "write");
  if (actor.type !== "user") throw new AppError("forbidden", "Only people can send test emails");
  const d = await loadDraft(id);
  if (!d.mailboxId) throw new AppError("rule_violation", "Pick a sending mailbox first");
  const rendered = await renderDraft(d);
  const creds = await mailboxCredentials(d.mailboxId);
  const res = await sendViaSmtp(
    { host: creds.smtpHost, port: creds.smtpPort, secure: creds.smtpSecure, username: creds.username, password: creds.password },
    { from: { name: creds.fromName, address: creds.address }, to: toAddress, rendered, subjectPrefix: opts.prefix === false ? "" : (await getSettings()).testSubjectPrefix },
  );
  await prisma.$transaction((tx) => logActivity(tx, actor, "send_test", "email", id, null, { to: toAddress, messageId: res.messageId }));
  return res;
}

/** The exact MIME that would be sent, for inspection. */
export async function draftMime(actor: Actor, id: string) {
  requireScope(actor, "read");
  const d = await loadDraft(id);
  const rendered = await renderDraft(d);
  return buildMime({
    from: { name: d.mailbox?.fromName, address: d.mailbox?.address ?? "unset@example.com" },
    to: d.contact.email ?? "",
    rendered,
  });
}

export async function draftStatus(actor: Actor, id: string) {
  requireScope(actor, "read");
  const d = await prisma.emailDraft.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, status: true, rejectionComment: true, scheduledAt: true, approvedAt: true, sentAt: true, authorType: true, authorId: true },
  });
  if (!d) notFound("Email");
  if (actor.role !== "admin" && !isAuthor(actor, d)) throw new AppError("forbidden", "Not your draft");
  return d;
}

/**
 * "Send this email": admins approve it straight onto the schedule; Claude and
 * members submit it for approval, with an optional preferred earliest time.
 */
export async function requestSend(actor: Actor, id: string, opts: { preferredAt?: string | null } = {}) {
  requireScope(actor, "write");
  const d = await loadDraft(id);
  if (opts.preferredAt) {
    const t = new Date(opts.preferredAt);
    if (Number.isNaN(t.getTime())) throw new AppError("bad_request", "Invalid preferred time");
    if (EDITABLE.includes(d.status)) await prisma.emailDraft.update({ where: { id }, data: { scheduledAt: t } });
  }
  if (actor.type === "user" && actor.role === "admin") {
    const after = await approveDraft(actor, id, {});
    return { status: after.status, scheduledAt: after.scheduledAt, plan: after.plan };
  }
  const r = await submitDraft(actor, id);
  return { status: r.draft.status, approvalId: r.approvalId, preferredAt: opts.preferredAt ?? null };
}
