import { advanceCompanyDeals } from "./deal-flow";
import type { ParsedMail } from "mailparser";
import { z } from "zod";
import { prisma } from "../db";
import { type Actor, requireScope, systemActor } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { fetchNewMessages } from "../email/imap";
import { mailboxCredentials } from "./mailboxes";
import { markContactUndeliverable } from "./bounces";
import { stopContactEnrollments } from "./sequences";
import { isFreeMail } from "./leads";
import { createContact } from "./contacts";

export const CLASSIFICATIONS = ["interested", "not_now", "not_interested", "unsubscribe", "out_of_office", "bounce", "other"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

const syncer: Actor = { ...systemActor, name: "Inbox sync" };

export interface InboundMail {
  messageId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  from: string;
  to?: string | null;
  subject: string;
  text: string;
  html?: string | null;
  date?: Date | null;
  autoSubmitted?: string | null;
  uid?: number;
}

export function fromParsed(p: ParsedMail, uid?: number): InboundMail {
  const refs = Array.isArray(p.references) ? p.references : p.references ? p.references.split(/\s+/) : [];
  const auto = p.headers.get("auto-submitted");
  const to = Array.isArray(p.to) ? p.to[0] : p.to;
  return {
    messageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    from: p.from?.value[0]?.address?.toLowerCase() ?? "",
    to: to?.value[0]?.address?.toLowerCase() ?? null,
    subject: p.subject ?? "(no subject)",
    text: p.text ?? "",
    html: typeof p.html === "string" ? p.html : null,
    date: p.date ?? null,
    autoSubmitted: typeof auto === "string" ? auto : null,
    uid,
  };
}

/** Only the new part of a reply, without the quoted thread below it. */
export function stripQuoted(text: string) {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const l of lines) {
    if (/^On .+wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^From: .+/.test(l) && out.length > 0) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").trim();
}

export function isBounce(m: Pick<InboundMail, "from" | "subject">) {
  return /mailer-daemon|postmaster/i.test(m.from) || /undeliver|delivery status notification|failure notice|returned mail|delivery has failed|mail delivery failed/i.test(m.subject);
}

/** Rule-based first pass. People and Claude can change it with classify_reply. */
export function classify(m: Pick<InboundMail, "from" | "subject" | "text" | "autoSubmitted">): Classification {
  if (isBounce(m)) return "bounce";
  const body = stripQuoted(m.text).slice(0, 2000);
  const all = `${m.subject}\n${body}`;
  if ((m.autoSubmitted && m.autoSubmitted !== "no") || /out of (the )?office|automatic reply|auto.?reply|on (annual )?leave|away from (my )?(desk|email)|vacation/i.test(all)) return "out_of_office";
  if (/unsubscribe|remove me|take me off|stop (emailing|contacting)|do not (contact|email)|don'?t (contact|email) me/i.test(all)) return "unsubscribe";
  if (/not interested|no thanks|no thank you|we'?re (good|all set)|not a fit|we do (this|it) in.?house|not for us/i.test(body)) return "not_interested";
  if (/not (right )?now|maybe later|next (quarter|year|month)|(reach|check) (back|in) (in|later|next)|not at the moment|no budget|circle back|bad timing/i.test(body)) return "not_now";
  if (/interested|sounds (good|great)|let'?s (chat|talk|speak)|book a|(a|quick) call|meeting|tell me more|send (it|them|those|over)|happy to|keen|would love|yes[,.! ]/i.test(body)) return "interested";
  return "other";
}

function bounceRecipient(text: string): string | null {
  const m = /(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s>]+@[^\s>]+)>?/i.exec(text);
  if (m) return m[1]!.toLowerCase();
  return null;
}

/** Store one incoming email and apply its effects. Returns null when it isn't from a lead (ignored). */
export async function processInbound(mailboxId: string, m: InboundMail) {
  const messageIdHeader = m.messageId || `<imap-${mailboxId}-${m.uid ?? Date.now()}@local>`;
  if (await prisma.message.findUnique({ where: { messageIdHeader } })) return null;

  const refs = [m.inReplyTo, ...(m.references ?? [])].filter((x): x is string => Boolean(x));
  const original = refs.length
    ? await prisma.message.findFirst({ where: { messageIdHeader: { in: refs }, direction: "outbound" }, orderBy: { createdAt: "desc" } })
    : null;

  const bounce = isBounce(m);
  let contactId = original?.contactId ?? null;
  if (!contactId) {
    const addr = bounce ? bounceRecipient(m.text) : m.from;
    if (addr) contactId = (await prisma.contact.findFirst({ where: { email: addr }, select: { id: true } }))?.id ?? null;
    // many bounce notices only name the address in the text ("Delivery to x@y failed"): take the
    // first address in it that belongs to a contact we have actually emailed
    if (!contactId && bounce) {
      const candidates = [...new Set((m.text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((x) => x.toLowerCase()))].slice(0, 20);
      if (candidates.length) {
        const hit = await prisma.contact.findFirst({
          where: { email: { in: candidates }, messages: { some: { direction: "outbound" } } },
          select: { id: true },
        });
        contactId = hit?.id ?? null;
      }
    }
  }
  if (!contactId && !bounce) {
    // someone we haven't got as a contact, writing from a company we know (a colleague answering, say):
    // keep it, tied to the company, so it can be linked to a contact from the inbox
    const companyId = await companyForSender(m.from);
    if (companyId) return storeCompanyReply(mailboxId, m, messageIdHeader, companyId, original);
  }
  if (!contactId) return null; // not a lead: leave it in the mailbox, don't import

  const classification = classify(m);
  const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
  return prisma.$transaction(async (tx) => {
    const msg = await tx.message.create({
      data: {
        contactId,
        mailboxId,
        direction: "inbound",
        subject: m.subject,
        bodyText: m.text,
        bodyHtml: m.html ?? null,
        messageIdHeader,
        inReplyTo: m.inReplyTo ?? null,
        references: m.references?.join(" ") || null,
        threadId: original?.threadId ?? original?.messageIdHeader ?? messageIdHeader,
        classification,
        classifiedBy: "rules",
        fromAddress: m.from,
        toAddress: m.to ?? null,
        isBounce: bounce,
        imapUid: m.uid ?? null,
        sentAt: m.date ?? new Date(),
      },
    });
    if (bounce) {
      await markContactUndeliverable(tx, syncer, contactId, { reason: "Address bounced (bounce message received)" });
      return msg;
    }
    await logActivity(tx, syncer, "receive", "message", msg.id, null, { from: m.from, subject: m.subject, classification, contactId });
    await applyClassificationEffects(tx, contactId, classification, m.subject);
    return msg;
  });
}

/** The company whose domain the sender writes from (not for free-mail addresses). */
async function companyForSender(from: string): Promise<string | null> {
  const domain = from.split("@")[1]?.toLowerCase().trim();
  if (!domain || isFreeMail(from)) return null;
  const candidates = [domain, domain.replace(/^www\./, "")];
  // mail.acme.co.uk -> acme.co.uk as a fallback
  const parts = domain.split(".");
  if (parts.length > 2) candidates.push(parts.slice(1).join("."));
  const co = await prisma.company.findFirst({ where: { domain: { in: candidates }, deletedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true } });
  return co?.id ?? null;
}

async function storeCompanyReply(
  mailboxId: string,
  m: InboundMail,
  messageIdHeader: string,
  companyId: string,
  original: { threadId: string | null; messageIdHeader: string | null } | null,
) {
  const classification = classify(m);
  return prisma.$transaction(async (tx) => {
    const msg = await tx.message.create({
      data: {
        contactId: null,
        companyId,
        mailboxId,
        direction: "inbound",
        subject: m.subject,
        bodyText: m.text,
        bodyHtml: m.html ?? null,
        messageIdHeader,
        inReplyTo: m.inReplyTo ?? null,
        references: m.references?.join(" ") || null,
        threadId: original?.threadId ?? original?.messageIdHeader ?? messageIdHeader,
        classification,
        classifiedBy: "rules",
        fromAddress: m.from,
        toAddress: m.to ?? null,
        isBounce: false,
        imapUid: m.uid ?? null,
        sentAt: m.date ?? new Date(),
      },
    });
    await logActivity(tx, syncer, "receive", "message", msg.id, null, { from: m.from, subject: m.subject, classification, companyId, unknownSender: true });
    if (classification !== "out_of_office") {
      // someone at the company answered: don't keep following up with their colleague
      const enrolled = await tx.enrollment.findMany({ where: { status: { in: ["active", "paused"] }, contact: { companyId } }, select: { contactId: true } });
      for (const e of new Set(enrolled.map((x) => x.contactId))) await stopContactEnrollments(tx, e, "replied", `${m.from} replied for the company`, true);
      if (classification === "not_interested") {
        await advanceCompanyDeals(tx, companyId, "lost", ["new", "researched", "contacted", "replied"], `${m.from} replied: not interested`, { lostReason: "not_interested" });
      } else if (classification !== "unsubscribe") {
        await advanceCompanyDeals(tx, companyId, "replied", ["new", "researched", "contacted"], `Reply from ${m.from}`);
      }
      await tx.task.create({ data: { companyId, text: `Reply from ${m.from} (not a contact yet): “${m.subject.slice(0, 80)}”. Link it to a contact in the inbox.`, dueAt: new Date(), createdBy: "Inbox sync" } });
    }
    return msg;
  });
}

export const linkMessageInput = z.union([
  z.object({ contactId: z.string().min(1) }),
  z.object({ create: z.object({ firstName: z.string().trim().max(100).optional(), lastName: z.string().trim().max(100).optional(), title: z.string().trim().max(200).optional() }) }),
]);

/**
 * Tie a reply from an unknown sender to a contact: an existing one, or a new contact at that company with
 * the sender's address. Other unlinked mail from the same address is linked too.
 */
export async function linkMessageToContact(actor: Actor, messageId: string, input: unknown) {
  requireScope(actor, "write");
  const body = linkMessageInput.parse(input);
  const m = await prisma.message.findUnique({ where: { id: messageId } });
  if (!m || m.direction !== "inbound") notFound("Reply");
  if (m.contactId) throw new AppError("rule_violation", "This reply is already linked to a contact");
  let contactId: string;
  if ("contactId" in body) {
    const c = await prisma.contact.findFirst({ where: { id: body.contactId, deletedAt: null } });
    if (!c) notFound("Contact");
    contactId = c.id;
  } else {
    if (!m.fromAddress) throw new AppError("rule_violation", "This reply has no sender address");
    const existing = await prisma.contact.findFirst({ where: { email: m.fromAddress, deletedAt: null } });
    contactId = existing
      ? existing.id
      : (await createContact(actor, { ...body.create, email: m.fromAddress, companyId: m.companyId, emailSource: "other", emailStatus: "valid" })).id;
  }
  return prisma.$transaction(async (tx) => {
    const r = await tx.message.updateMany({
      where: { contactId: null, direction: "inbound", OR: [{ id: messageId }, ...(m.fromAddress ? [{ fromAddress: m.fromAddress }] : [])] },
      data: { contactId, companyId: null },
    });
    await logActivity(tx, actor, "link_reply", "message", messageId, { contactId: null, companyId: m.companyId }, { contactId, messagesLinked: r.count });
    return { contactId, messagesLinked: r.count };
  });
}

async function applyClassificationEffects(tx: Parameters<typeof stopContactEnrollments>[0], contactId: string, classification: Classification, subject: string) {
  if (classification === "out_of_office" || classification === "bounce") return;
  const contact = await tx.contact.findUniqueOrThrow({ where: { id: contactId } });
  if (classification === "unsubscribe") {
    if (!contact.unsubscribed) {
      await tx.contact.update({ where: { id: contactId }, data: { unsubscribed: true } });
      await tx.emailDraft.updateMany({
        where: { contactId, status: { in: ["draft", "pending_approval", "approved", "scheduled"] } },
        data: { status: "rejected", rejectionComment: "Contact asked to unsubscribe" },
      });
      await logActivity(tx, syncer, "unsubscribe", "contact", contactId, { unsubscribed: false }, { unsubscribed: true, reason: "reply" });
    }
    await stopContactEnrollments(tx, contactId, "unsubscribed", "Asked to unsubscribe");
    await advanceCompanyDeals(tx, contact.companyId, "lost", ["new", "researched", "contacted", "replied"], `${contact.email} asked to unsubscribe`, { lostReason: "unsubscribed" });
    return;
  }
  await stopContactEnrollments(tx, contactId, "replied", "Contact replied", true);
  if (classification === "not_interested") {
    await advanceCompanyDeals(tx, contact.companyId, "lost", ["new", "researched", "contacted", "replied"], `${contact.email} replied: not interested`, { lostReason: "not_interested" });
    return;
  }
  await advanceCompanyDeals(tx, contact.companyId, "replied", ["new", "researched", "contacted"], `Reply from ${contact.email}`);
  if (classification === "interested" || classification === "other") {
    const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email;
    await tx.task.create({ data: { contactId, text: `Reply to ${name}: “${subject.slice(0, 80)}”`, dueAt: new Date(), createdBy: "Inbox sync" } });
  }
}

/** Pull new mail for one mailbox. */
export async function syncMailbox(mailboxId: string) {
  const creds = await mailboxCredentials(mailboxId);
  try {
    const { messages, maxUid } = await fetchNewMessages(
      { host: creds.imapHost, port: creds.imapPort, username: creds.username, password: creds.password },
      creds.imapLastUid,
    );
    let imported = 0;
    for (const f of messages) if (await processInbound(mailboxId, fromParsed(f.parsed, f.uid))) imported++;
    await prisma.mailbox.update({ where: { id: mailboxId }, data: { imapLastUid: maxUid, imapSyncedAt: new Date() } });
    return { mailboxId, fetched: messages.length, imported };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await prisma.mailbox.update({ where: { id: mailboxId }, data: { lastError: `IMAP: ${msg}`, imapSyncedAt: new Date() } });
    return { mailboxId, fetched: 0, imported: 0, error: msg };
  }
}

export async function syncAllMailboxes() {
  const list = await prisma.mailbox.findMany({ where: { active: true }, select: { id: true } });
  const out = [];
  for (const m of list) out.push(await syncMailbox(m.id));
  return out;
}

export async function syncNow(actor: Actor) {
  requireScope(actor, "read");
  if (actor.type !== "user") throw new AppError("forbidden", "Only people can trigger a sync");
  return syncAllMailboxes();
}

export const inboxQuery = z.object({
  classification: z.enum(CLASSIFICATIONS).optional(),
  unread: z.coerce.boolean().optional(),
  contactId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function listInbox(actor: Actor, input: unknown = {}) {
  requireScope(actor, "read");
  const q = inboxQuery.parse(input);
  const where = {
    direction: "inbound" as const,
    classification: q.classification,
    contactId: q.contactId,
    readAt: q.unread ? null : undefined,
  };
  const [total, rows, counts] = await Promise.all([
    prisma.message.count({ where }),
    prisma.message.findMany({
      where,
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      take: q.limit,
      skip: q.offset,
      include: { contact: { include: { company: true } }, company: { select: { id: true, name: true } }, mailbox: { select: { address: true } } },
    }),
    prisma.message.groupBy({ by: ["classification"], where: { direction: "inbound" }, _count: true }),
  ]);
  return {
    total,
    counts: Object.fromEntries(counts.map((c) => [c.classification ?? "other", c._count])),
    unread: await prisma.message.count({ where: { direction: "inbound", readAt: null } }),
    messages: rows.map((m) => ({
      id: m.id,
      subject: m.subject,
      snippet: stripQuoted(m.bodyText ?? "").replace(/\s+/g, " ").slice(0, 180),
      from: m.fromAddress,
      classification: m.classification,
      classifiedBy: m.classifiedBy,
      isBounce: m.isBounce,
      read: Boolean(m.readAt),
      receivedAt: m.sentAt ?? m.createdAt,
      threadId: m.threadId,
      mailbox: m.mailbox?.address ?? null,
      contact: m.contact ? { id: m.contact.id, name: [m.contact.firstName, m.contact.lastName].filter(Boolean).join(" ") || m.contact.email, company: m.contact.company?.name ?? null } : null,
      /** set when the sender isn't a contact yet but writes from a known company's domain */
      company: !m.contact && m.company ? m.company : null,
    })),
  };
}

export async function getThread(actor: Actor, messageId: string) {
  requireScope(actor, "read");
  const m = await prisma.message.findUnique({ where: { id: messageId } });
  if (!m) notFound("Message");
  const thread = await prisma.message.findMany({
    where: m.threadId ? { threadId: m.threadId } : { id: m.id },
    orderBy: { sentAt: "asc" },
    include: { mailbox: { select: { id: true, address: true } } },
  });
  const contact = m.contactId ? await prisma.contact.findUnique({ where: { id: m.contactId }, include: { company: true } }) : null;
  // an unlinked reply from a known company: offer its contacts to link to
  const company = !contact && m.companyId
    ? await prisma.company.findFirst({
        where: { id: m.companyId, deletedAt: null },
        select: { id: true, name: true, domain: true, contacts: { where: { deletedAt: null }, select: { id: true, firstName: true, lastName: true, email: true } } },
      })
    : null;
  const replies = await prisma.emailDraft.findMany({
    where: { inReplyToId: { in: thread.map((t) => t.id) }, deletedAt: null, status: { not: "sent" } },
    select: { id: true, status: true, subject: true, updatedAt: true },
  });
  if (actor.type === "user" && !m.readAt && m.direction === "inbound") {
    await prisma.message.updateMany({ where: { threadId: m.threadId ?? undefined, id: m.threadId ? undefined : m.id, direction: "inbound", readAt: null }, data: { readAt: new Date() } });
  }
  return {
    contact,
    company,
    messages: thread.map((t) => ({
      id: t.id,
      direction: t.direction,
      subject: t.subject,
      text: t.direction === "inbound" ? t.bodyText : t.bodyText,
      html: t.bodyHtml,
      from: t.fromAddress,
      to: t.toAddress,
      at: t.sentAt ?? t.createdAt,
      classification: t.classification,
      classifiedBy: t.classifiedBy,
      mailbox: t.mailbox,
    })),
    pendingReplies: replies,
  };
}

export async function classifyReply(actor: Actor, messageId: string, classification: string) {
  requireScope(actor, "write");
  const c = z.enum(CLASSIFICATIONS).parse(classification);
  const m = await prisma.message.findUnique({ where: { id: messageId } });
  if (!m || m.direction !== "inbound") notFound("Reply");
  return prisma.$transaction(async (tx) => {
    const after = await tx.message.update({ where: { id: messageId }, data: { classification: c, classifiedBy: actor.type === "claude" ? "claude" : actor.name } });
    await logActivity(tx, actor, "classify", "message", messageId, { classification: m.classification }, { classification: c });
    // unsubscribe intent is honoured whoever tags it
    if (c === "unsubscribe" && m.contactId && m.classification !== "unsubscribe") await applyClassificationEffects(tx, m.contactId, "unsubscribe", m.subject);
    if (c === "not_interested" && m.contactId && m.classification !== "not_interested") {
      const contact = await tx.contact.findUnique({ where: { id: m.contactId }, select: { companyId: true, email: true } });
      await advanceCompanyDeals(tx, contact?.companyId, "lost", ["new", "researched", "contacted", "replied"], `Reply from ${contact?.email} tagged not interested by ${actor.name}`, { lostReason: "not_interested" });
    }
    // a reply tagged as a bounce by hand: the address is dead, so stop everything to it
    if (c === "bounce" && m.contactId && m.classification !== "bounce") {
      await tx.message.update({ where: { id: messageId }, data: { isBounce: true } });
      await markContactUndeliverable(tx, actor, m.contactId, { reason: `Marked as a bounce by ${actor.name}` });
    }
    return after;
  });
}

export async function markRead(actor: Actor, messageId: string, read: boolean) {
  requireScope(actor, "write");
  return prisma.message.update({ where: { id: messageId }, data: { readAt: read ? new Date() : null } });
}
