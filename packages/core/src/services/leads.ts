import { z } from "zod";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError } from "../errors";
import { logActivity } from "../activity";
import { Prisma } from "@prisma/client";
import type { Tx } from "../db";
import { companyInput, contactInput, importRow, normalizeDomain, EMAIL_SOURCES, OUTSOURCING_SIGNALS, PLATFORMS, type ImportRow } from "../validation";
import { withResearchDate } from "./companies";

/**
 * Find the company a lead belongs to: by domain when there is one, otherwise by
 * exact name (case-insensitive) among companies that have no domain either.
 */
export async function findCompanyForLead(tx: Tx, domain: string | null | undefined, name: string) {
  if (domain) return tx.company.findUnique({ where: { domain } });
  return tx.company.findFirst({ where: { domain: null, name: { equals: name.trim(), mode: "insensitive" } }, orderBy: [{ deletedAt: { sort: "desc", nulls: "first" } }, { createdAt: "asc" }] });
}

const truthy = (v: unknown) => v === true || (typeof v === "string" && /^(y|yes|true|1|x)$/i.test(v.trim()));
function pick<T extends readonly string[]>(list: T, v?: string): T[number] | null {
  if (!v) return null;
  const k = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (list as readonly string[]).includes(k) ? (k as T[number]) : null;
}

/** Create a company (or reuse one with the same domain) plus an optional contact and a "new" deal. */
export const createLeadInput = z.object({
  company: companyInput,
  contact: contactInput.omit({ companyId: true }).optional(),
  createDeal: z.boolean().default(true),
});

export async function createLead(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const parsed = createLeadInput.parse(input);
  const data = { ...parsed, company: withResearchDate(parsed.company) };
  return prisma.$transaction(async (tx) => {
    let company = await findCompanyForLead(tx, data.company.domain, data.company.name);
    let companyCreated = false;
    if (!company) {
      company = await tx.company.create({ data: data.company });
      companyCreated = true;
      await logActivity(tx, actor, "create", "company", company.id, null, company);
    } else if (company.deletedAt) {
      company = await tx.company.update({ where: { id: company.id }, data: { ...data.company, deletedAt: null } });
      companyCreated = true;
      await logActivity(tx, actor, "restore", "company", company.id, null, company);
    }
    let contact = null;
    if (data.contact && (data.contact.email || data.contact.firstName || data.contact.lastName)) {
      if (data.contact.email) {
        const clash = await tx.contact.findUnique({ where: { email: data.contact.email } });
        if (clash && !clash.deletedAt) throw new AppError("conflict", `A contact with email ${data.contact.email} already exists`, { id: clash.id });
        if (clash) {
          contact = await tx.contact.update({ where: { id: clash.id }, data: { ...data.contact, companyId: company.id, deletedAt: null } });
        }
      }
      if (!contact) contact = await tx.contact.create({ data: { ...data.contact, companyId: company.id } });
      if (contact.isPrimary) await tx.contact.updateMany({ where: { companyId: company.id, id: { not: contact.id } }, data: { isPrimary: false } });
      await logActivity(tx, actor, "create", "contact", contact.id, null, contact);
    }
    let deal = null;
    if (data.createDeal && companyCreated) {
      deal = await tx.deal.create({ data: { companyId: company.id, title: company.name, stage: "new" } });
      await logActivity(tx, actor, "create", "deal", deal.id, null, deal);
    }
    return { company, contact, deal, companyCreated };
  });
}

export interface ImportResult {
  companiesCreated: number;
  companiesMatched: number;
  contactsCreated: number;
  contactsSkipped: number;
  errors: { row: number; message: string }[];
}

function splitName(full?: string) {
  if (!full) return { firstName: undefined, lastName: undefined };
  const parts = full.trim().split(/\s+/);
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || undefined };
}

/**
 * Import leads. Companies are deduped by normalised domain (taken from the
 * domain column, the website column, or the contact's email). Existing
 * companies are matched, not overwritten; blank fields on them are filled in.
 * Contacts are deduped by email.
 */
export async function bulkImport(actor: Actor, rows: unknown[], opts: { source?: string; createDeals?: boolean } = {}) {
  requireScope(actor, "write");
  if (!Array.isArray(rows)) throw new AppError("bad_request", "rows must be an array");
  if (rows.length > 5000) throw new AppError("bad_request", "Import at most 5,000 rows at a time");
  const createDeals = opts.createDeals ?? true;
  const result: ImportResult = { companiesCreated: 0, companiesMatched: 0, contactsCreated: 0, contactsSkipped: 0, errors: [] };
  const seenDomains = new Map<string, string>(); // domain -> company id within this import

  for (let i = 0; i < rows.length; i++) {
    const parsed = importRow.safeParse(rows[i]);
    if (!parsed.success) {
      result.errors.push({ row: i + 1, message: parsed.error.issues[0]?.message ?? "Invalid row" });
      continue;
    }
    const r: ImportRow = parsed.data;
    const email = r.email?.trim().toLowerCase() || undefined;
    const rawDomain = r.domain || r.website || (email && !isFreeMail(email) ? email : "");
    let domain: string | null = rawDomain ? normalizeDomain(rawDomain) : null;
    if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
      if (r.domain) {
        result.errors.push({ row: i + 1, message: `Not a valid domain: ${r.domain}` });
        continue;
      }
      domain = null; // an unreadable website column is not worth failing the row over
    }
    const companyName = r.companyName?.trim() || domain;
    if (!companyName) {
      result.errors.push({ row: i + 1, message: "Needs a company name, a domain or website, or a business email" });
      continue;
    }
    const key = domain ?? `name:${companyName.toLowerCase()}`;
    if (email && !z.string().email().safeParse(email).success) {
      result.errors.push({ row: i + 1, message: `Invalid email: ${email}` });
      continue;
    }
    try {
      await prisma.$transaction(async (tx) => {
        let companyId = seenDomains.get(key);
        if (!companyId) {
          const existing = await findCompanyForLead(tx, domain, companyName);
          const fit = r.fitScore === undefined || r.fitScore === "" ? undefined : Math.max(0, Math.min(100, Math.round(Number(r.fitScore))));
          const tags = typeof r.tags === "string" ? r.tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean) : r.tags;
          const teamSize = r.teamSize === undefined || r.teamSize === "" ? null : Math.round(Number(r.teamSize));
          const fields = {
            name: companyName,
            segment: r.segment || null,
            country: r.country || null,
            city: r.city || null,
            size: r.size || null,
            fitScore: Number.isFinite(fit) ? fit : null,
            source: r.source || opts.source || "import",
            website: r.website || null,
            tags: tags ?? [],
            phone: r.companyPhone || null,
            sharedEmail: r.sharedEmail && z.string().email().safeParse(r.sharedEmail.toLowerCase()).success ? r.sharedEmail.toLowerCase() : null,
            linkedinUrl: r.companyLinkedinUrl || null,
            teamSize: Number.isFinite(teamSize) ? teamSize : null,
            platform: pick(PLATFORMS, r.platform),
            outsourcingSignal: pick(OUTSOURCING_SIGNALS, r.outsourcingSignal) ?? "unknown",
            isCompetitor: truthy(r.competitor),
          };
          if (existing && !existing.deletedAt) {
            // fill blanks only
            const patch: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(fields)) {
              const cur = (existing as Record<string, unknown>)[k];
              const blank = cur === null || cur === "" || (Array.isArray(cur) && cur.length === 0) || (k === "outsourcingSignal" && cur === "unknown") || (k === "isCompetitor" && cur === false);
              if (blank && v !== null && v !== false && v !== "unknown" && !(Array.isArray(v) && v.length === 0)) patch[k] = v;
            }
            if (Object.keys(patch).length) {
              await tx.company.update({ where: { id: existing.id }, data: patch });
              await logActivity(tx, actor, "update", "company", existing.id, existing, patch);
            }
            companyId = existing.id;
            result.companiesMatched++;
          } else {
            const company = existing
              ? await tx.company.update({ where: { id: existing.id }, data: { ...fields, deletedAt: null } })
              : await tx.company.create({ data: { domain, ...fields } as Prisma.CompanyUncheckedCreateInput });
            await logActivity(tx, actor, "import", "company", company.id, null, company);
            if (createDeals) {
              const deal = await tx.deal.create({ data: { companyId: company.id, title: company.name, stage: "new" } });
              await logActivity(tx, actor, "create", "deal", deal.id, null, deal);
            }
            companyId = company.id;
            result.companiesCreated++;
          }
          seenDomains.set(key, companyId);
        } else {
          result.companiesMatched++;
        }

        const names = r.firstName || r.lastName ? { firstName: r.firstName, lastName: r.lastName } : splitName(r.fullName);
        if (email || names.firstName) {
          const contactData = {
            companyId,
            email: email ?? null,
            firstName: names.firstName || null,
            lastName: names.lastName || null,
            title: r.title || null,
            linkedinUrl: r.linkedinUrl || null,
            customLine: r.customLine || null,
            city: r.city || null,
            phone: r.phone || null,
            emailSource: pick(EMAIL_SOURCES, r.emailSource),
            isDecisionMaker: truthy(r.decisionMaker),
          };
          let revived: string | null = null;
          if (email) {
            const clash = await tx.contact.findUnique({ where: { email } });
            if (clash && !clash.deletedAt) {
              result.contactsSkipped++;
              return;
            }
            if (clash) revived = clash.id; // soft-deleted earlier: bring it back with the new data
          }
          const contact = revived
            ? await tx.contact.update({ where: { id: revived }, data: { ...contactData, deletedAt: null } })
            : await tx.contact.create({ data: contactData });
          await logActivity(tx, actor, "import", "contact", contact.id, null, contact);
          result.contactsCreated++;
        }
      });
    } catch (e) {
      result.errors.push({ row: i + 1, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}

const FREE = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "hotmail.co.uk", "yahoo.co.uk", "btinternet.com"]);
export function isFreeMail(email: string) {
  return FREE.has(email.split("@").pop() ?? "");
}

/* =====================================================================================
 * Leads workspace: each company's outreach stage, worked out from the data in one SQL query.
 * Nothing here is stored: change a contact, a draft or a reply and the stage follows.
 * ===================================================================================== */

/** In priority order: the first that matches wins. */
export const LEAD_STAGES = [
  "excluded",
  "do_not_contact",
  "interested",
  "replied",
  "in_sequence",
  "emailed",
  "queued",
  "awaiting_approval",
  "drafted",
  "ready",
  "ready_risky",
  "needs_contact",
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_STAGE_LABEL: Record<LeadStage, string> = {
  excluded: "Excluded",
  do_not_contact: "Do not contact",
  interested: "Interested",
  replied: "Replied",
  in_sequence: "In sequence",
  emailed: "Emailed",
  queued: "Queued",
  awaiting_approval: "Awaiting approval",
  drafted: "Drafted",
  ready: "Ready",
  ready_risky: "Ready (catch-all)",
  needs_contact: "Needs contact",
};

export const SIZE_BANDS = ["1-5", "6-10", "11-20", "21-50", "50+"] as const;
const SIZE_RANGE: Record<(typeof SIZE_BANDS)[number], [number, number]> = {
  "1-5": [1, 5],
  "6-10": [6, 10],
  "11-20": [11, 20],
  "21-50": [21, 50],
  "50+": [51, 1_000_000],
};

/** Category tabs on the Leads page, driven by segment and tags. Apollo batches (tag apollo-YYYY-MM) are added from the data. */
export const LEAD_CATEGORIES: { key: string; label: string; segments?: string[]; tags?: string[] }[] = [
  { key: "hiring", label: "Hiring devs", segments: ["Hiring dev roles"], tags: ["hiring-devs"] },
  { key: "design", label: "Design agencies", segments: ["Small design agency"] },
  { key: "marketing", label: "Marketing agencies", segments: ["Marketing agency"] },
  { key: "web", label: "Web & digital", segments: ["Web & digital agency"] },
  { key: "white_label", label: "White-label", segments: ["White-label keyword"] },
];
const KNOWN_SEGMENTS = LEAD_CATEGORIES.flatMap((c) => c.segments ?? []);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function apolloLabel(tag: string) {
  const m = /^apollo-(\d{4})-(\d{2})$/.exec(tag);
  return m ? `Apollo (${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]})` : tag;
}

/** "a,b" or ["a","b"] → ["a","b"] */
const list = z.preprocess(
  (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : v),
  z.array(z.string().trim()).transform((a) => a.filter(Boolean)),
);
const flag = z.preprocess((v) => (v === "true" || v === "1" || v === true ? true : v === "false" || v === "0" || v === false ? false : undefined), z.boolean().optional());

export const LEAD_SORTS = ["fit", "company", "country", "size", "stage", "last_emailed", "next_send", "replies"] as const;

export const leadQuery = z.object({
  /** a key from LEAD_CATEGORIES, "apollo-YYYY-MM", "uncategorised" or "all" */
  category: z.string().optional(),
  stage: list.pipe(z.array(z.enum(LEAD_STAGES))).optional(),
  country: list.optional(),
  size: z.enum(SIZE_BANDS).optional(),
  fitMin: z.coerce.number().int().min(0).max(100).optional(),
  /** the best contact's email status; "none" = no usable email */
  emailStatus: z.enum(["valid", "risky", "unverified", "invalid", "bounced", "none"]).optional(),
  source: z.string().optional(),
  /** companies with any of these tags */
  tags: list.optional(),
  hasLinkedin: flag,
  /** company name, domain, or a person's name or email */
  q: z.string().trim().optional(),
  sort: z.enum(LEAD_SORTS).default("fit"),
  dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type LeadQuery = z.input<typeof leadQuery>;
type ParsedLeadQuery = z.output<typeof leadQuery>;

function categoryPredicate(key: string | undefined): Prisma.Sql {
  if (!key || key === "all") return Prisma.sql`TRUE`;
  if (key === "uncategorised") {
    return Prisma.sql`(coalesce(co.segment, '') NOT IN (${Prisma.join(KNOWN_SEGMENTS)}) AND NOT (co.tags && ARRAY[${Prisma.join(LEAD_CATEGORIES.flatMap((c) => c.tags ?? []))}]::text[]))`;
  }
  if (/^apollo-\d{4}-\d{2}$/.test(key)) return Prisma.sql`(${key} = ANY(co.tags))`;
  const c = LEAD_CATEGORIES.find((x) => x.key === key);
  if (!c) throw new AppError("bad_request", `Unknown category "${key}"`);
  const parts: Prisma.Sql[] = [];
  if (c.segments?.length) parts.push(Prisma.sql`co.segment IN (${Prisma.join(c.segments)})`);
  if (c.tags?.length) parts.push(Prisma.sql`co.tags && ARRAY[${Prisma.join(c.tags)}]::text[]`);
  return Prisma.sql`(${Prisma.join(parts, " OR ")})`;
}

/** Filters on the company itself (everything except category, stage and the best contact's email status). */
function companyFilters(q: ParsedLeadQuery): Prisma.Sql {
  const w: Prisma.Sql[] = [Prisma.sql`co.deleted_at IS NULL`];
  if (q.country?.length) w.push(Prisma.sql`lower(co.country) IN (${Prisma.join(q.country.map((c) => c.toLowerCase()))})`);
  if (q.size) {
    const [lo, hi] = SIZE_RANGE[q.size];
    w.push(Prisma.sql`coalesce(co.team_size, nullif(substring(co.size from '\\d+'), '')::int) BETWEEN ${lo} AND ${hi}`);
  }
  if (q.fitMin !== undefined) w.push(Prisma.sql`co.fit_score >= ${q.fitMin}`);
  if (q.source) w.push(Prisma.sql`co.source = ${q.source}`);
  if (q.tags?.length) w.push(Prisma.sql`co.tags && ARRAY[${Prisma.join(q.tags)}]::text[]`);
  if (q.hasLinkedin !== undefined) {
    const has = Prisma.sql`(co.linkedin_url IS NOT NULL OR EXISTS (SELECT 1 FROM contacts x WHERE x.company_id = co.id AND x.deleted_at IS NULL AND x.linkedin_url IS NOT NULL))`;
    w.push(q.hasLinkedin ? has : Prisma.sql`NOT ${has}`);
  }
  if (q.q) {
    const like = `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    w.push(Prisma.sql`(co.name ILIKE ${like} OR co.domain ILIKE ${like} OR EXISTS (
      SELECT 1 FROM contacts x WHERE x.company_id = co.id AND x.deleted_at IS NULL
        AND (concat_ws(' ', x.first_name, x.last_name) ILIKE ${like} OR x.email ILIKE ${like} OR x.title ILIKE ${like})))`);
  }
  return Prisma.join(w, " AND ");
}

/**
 * The per-company rows with their stage. Aggregates are computed set-wise (one GROUP BY per table),
 * so the cost grows with the data, not with one query per company.
 */
function leadRowsSql(where: Prisma.Sql) {
  return Prisma.sql`
  WITH co AS (
    SELECT co.* FROM companies co WHERE ${where}
  ),
  ct AS (
    SELECT c.company_id,
      count(*) FILTER (WHERE c.email IS NOT NULL) AS with_email,
      count(*) FILTER (WHERE c.email IS NOT NULL AND NOT c.unsubscribed AND c.email_status NOT IN ('invalid', 'bounced')) AS usable,
      count(*) AS contacts,
      bool_or(c.email_status = 'bounced') AS any_bounced
    FROM contacts c JOIN co ON co.id = c.company_id
    WHERE c.deleted_at IS NULL
    GROUP BY c.company_id
  ),
  best AS (
    SELECT DISTINCT ON (c.company_id) c.company_id, c.id, c.first_name, c.last_name, c.title, c.email,
      c.email_status::text AS email_status, c.is_decision_maker, c.linkedin_url,
      (c.email IS NOT NULL AND NOT c.unsubscribed AND c.email_status NOT IN ('invalid', 'bounced')) AS usable
    FROM contacts c JOIN co ON co.id = c.company_id
    WHERE c.deleted_at IS NULL
    ORDER BY c.company_id,
      (c.email IS NOT NULL AND NOT c.unsubscribed AND c.email_status NOT IN ('invalid', 'bounced')) DESC,
      c.is_decision_maker DESC,
      CASE c.email_status WHEN 'valid' THEN 0 WHEN 'risky' THEN 1 WHEN 'unverified' THEN 2 ELSE 3 END,
      c.is_primary DESC, c.created_at, c.id
  ),
  dr AS (
    SELECT c.company_id,
      count(*) FILTER (WHERE d.status = 'sent') AS sent,
      count(*) FILTER (WHERE d.status IN ('approved', 'scheduled', 'sending')) AS queued,
      count(*) FILTER (WHERE d.status = 'pending_approval') AS pending,
      count(*) FILTER (WHERE d.status = 'draft') AS drafted,
      max(d.sent_at) AS last_sent,
      min(d.scheduled_at) FILTER (WHERE d.status IN ('approved', 'scheduled', 'sending')) AS next_send
    FROM email_drafts d JOIN contacts c ON c.id = d.contact_id JOIN co ON co.id = c.company_id
    WHERE d.deleted_at IS NULL AND c.deleted_at IS NULL
    GROUP BY c.company_id
  ),
  ms AS (
    SELECT coalesce(c.company_id, m.company_id) AS company_id,
      count(*) FILTER (WHERE NOT m.is_bounce AND coalesce(m.classification, '') NOT IN ('bounce', 'out_of_office')) AS replies,
      bool_or(m.classification = 'interested') AS interested,
      bool_or(m.classification = 'not_interested') AS not_interested,
      bool_or(m.is_bounce) AS any_bounce
    FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id AND c.deleted_at IS NULL
    WHERE m.direction = 'inbound' AND coalesce(c.company_id, m.company_id) IN (SELECT id FROM co)
    GROUP BY 1
  ),
  en AS (
    SELECT DISTINCT ON (c.company_id) c.company_id, e.current_step, e.next_send_at, s.name AS sequence_name
    FROM enrollments e JOIN contacts c ON c.id = e.contact_id JOIN co ON co.id = c.company_id JOIN sequences s ON s.id = e.sequence_id
    WHERE e.status = 'active' AND c.deleted_at IS NULL
    ORDER BY c.company_id, e.next_send_at NULLS LAST
  ),
  rows AS (
    SELECT co.id, co.name, co.domain, co.segment, co.country, co.city, co.size, co.team_size, co.fit_score, co.tags, co.source,
      co.status, co.is_competitor, co.linkedin_url, co.custom_fields->>'excludedReason' AS excluded_reason,
      coalesce(co.team_size, nullif(substring(co.size from '\\d+'), '')::int) AS size_n,
      coalesce(ct.contacts, 0)::int AS contact_count,
      best.id AS best_id, best.first_name AS best_first, best.last_name AS best_last, best.title AS best_title,
      best.email AS best_email, CASE WHEN best.usable THEN best.email_status ELSE NULL END AS best_status,
      coalesce(best.is_decision_maker, false) AS best_dm,
      dr.last_sent, dr.next_send, coalesce(ms.replies, 0)::int AS replies,
      en.current_step AS follow_up_step, en.next_send_at AS follow_up_at, en.sequence_name,
      (coalesce(ct.any_bounced, false) OR coalesce(ms.any_bounce, false)) AS bounced,
      coalesce(ms.not_interested, false) AS not_interested,
      CASE
        WHEN co.is_competitor OR co.status <> 'active' OR 'exclude' = ANY(co.tags) THEN 'excluded'
        WHEN coalesce(ct.with_email, 0) > 0 AND coalesce(ct.usable, 0) = 0 THEN 'do_not_contact'
        WHEN coalesce(ms.interested, false) THEN 'interested'
        WHEN coalesce(ms.replies, 0) > 0 THEN 'replied'
        WHEN coalesce(dr.sent, 0) > 0 AND en.company_id IS NOT NULL THEN 'in_sequence'
        WHEN coalesce(dr.sent, 0) > 0 THEN 'emailed'
        WHEN coalesce(dr.queued, 0) > 0 THEN 'queued'
        WHEN coalesce(dr.pending, 0) > 0 THEN 'awaiting_approval'
        WHEN coalesce(dr.drafted, 0) > 0 THEN 'drafted'
        WHEN best.usable AND best.email_status = 'valid' THEN 'ready'
        WHEN best.usable THEN 'ready_risky'
        ELSE 'needs_contact'
      END AS stage
    FROM co
    LEFT JOIN ct ON ct.company_id = co.id
    LEFT JOIN best ON best.company_id = co.id
    LEFT JOIN dr ON dr.company_id = co.id
    LEFT JOIN ms ON ms.company_id = co.id
    LEFT JOIN en ON en.company_id = co.id
  )`;
}

function outerFilters(q: ParsedLeadQuery, opts: { stage: boolean; category: boolean }): Prisma.Sql {
  const w: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (opts.stage && q.stage?.length) w.push(Prisma.sql`stage IN (${Prisma.join(q.stage)})`);
  if (q.emailStatus) w.push(q.emailStatus === "none" ? Prisma.sql`best_status IS NULL` : Prisma.sql`best_status = ${q.emailStatus}`);
  return Prisma.join(w, " AND ");
}

function orderBy(q: ParsedLeadQuery): Prisma.Sql {
  const desc = (q.dir ?? (["fit", "replies", "last_emailed"].includes(q.sort) ? "desc" : "asc")) === "desc";
  const d = desc ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const verifiedFirst = Prisma.sql`(best_status = 'valid') DESC NULLS LAST`;
  switch (q.sort) {
    case "company": return Prisma.sql`lower(name) ${d}, id`;
    case "country": return Prisma.sql`country ${d} NULLS LAST, fit_score DESC NULLS LAST, id`;
    case "size": return Prisma.sql`size_n ${d} NULLS LAST, id`;
    case "stage": return Prisma.sql`array_position(ARRAY[${Prisma.join([...LEAD_STAGES])}]::text[], stage) ${d}, fit_score DESC NULLS LAST, id`;
    case "last_emailed": return Prisma.sql`last_sent ${d} NULLS LAST, id`;
    case "next_send": return Prisma.sql`least(next_send, follow_up_at) ${d} NULLS LAST, id`;
    case "replies": return Prisma.sql`replies ${d}, last_sent DESC NULLS LAST, id`;
    default: return Prisma.sql`fit_score ${d} NULLS LAST, ${verifiedFirst}, lower(name), id`;
  }
}

type LeadSqlRow = {
  id: string; name: string; domain: string | null; segment: string | null; country: string | null; city: string | null;
  size: string | null; team_size: number | null; fit_score: number | null; tags: string[]; source: string | null;
  status: string; is_competitor: boolean; linkedin_url: string | null; excluded_reason: string | null; contact_count: number;
  best_id: string | null; best_first: string | null; best_last: string | null; best_title: string | null; best_email: string | null;
  best_status: string | null; best_dm: boolean; last_sent: Date | null; next_send: Date | null; replies: number;
  follow_up_step: number | null; follow_up_at: Date | null; sequence_name: string | null; bounced: boolean; not_interested: boolean;
  stage: LeadStage; total: bigint;
};

function toLead(r: LeadSqlRow) {
  return {
    id: r.id,
    name: r.name,
    domain: r.domain,
    segment: r.segment,
    country: r.country,
    city: r.city,
    size: r.size ?? (r.team_size ? String(r.team_size) : null),
    fitScore: r.fit_score,
    tags: r.tags,
    source: r.source,
    linkedinUrl: r.linkedin_url,
    contactCount: r.contact_count,
    stage: r.stage,
    excludedReason: r.excluded_reason,
    flags: { bounced: r.bounced, notInterested: r.not_interested },
    bestContact: r.best_id
      ? {
          id: r.best_id,
          name: [r.best_first, r.best_last].filter(Boolean).join(" ") || null,
          title: r.best_title,
          email: r.best_email,
          emailStatus: r.best_status,
          isDecisionMaker: r.best_dm,
        }
      : null,
    lastEmailedAt: r.last_sent,
    nextSendAt: r.next_send,
    replies: r.replies,
    followUp: r.follow_up_step ? { step: r.follow_up_step, at: r.follow_up_at, sequence: r.sequence_name } : null,
  };
}
export type LeadRow = ReturnType<typeof toLead>;

/** One page of leads with their stage, plus the counts for the stage pills. */
export async function listLeads(actor: Actor, input: unknown = {}) {
  requireScope(actor, "read");
  const q = leadQuery.parse(input);
  const base = leadRowsSql(Prisma.sql`${companyFilters(q)} AND ${categoryPredicate(q.category)}`);
  const [rows, counts] = await Promise.all([
    prisma.$queryRaw<LeadSqlRow[]>`${base}
      SELECT *, count(*) OVER () AS total FROM rows WHERE ${outerFilters(q, { stage: true, category: true })}
      ORDER BY ${orderBy(q)} LIMIT ${q.limit} OFFSET ${q.offset}`,
    stageCountsFor(q),
  ]);
  const total = rows.length ? Number(rows[0]!.total) : q.offset > 0 ? await countLeads(q) : 0;
  return { items: rows.map(toLead), total, limit: q.limit, offset: q.offset, stageCounts: counts };
}

async function countLeads(q: ParsedLeadQuery) {
  const base = leadRowsSql(Prisma.sql`${companyFilters(q)} AND ${categoryPredicate(q.category)}`);
  const [r] = await prisma.$queryRaw<{ n: bigint }[]>`${base} SELECT count(*) AS n FROM rows WHERE ${outerFilters(q, { stage: true, category: true })}`;
  return Number(r?.n ?? 0);
}

/** Counts per stage for the current category and filters (ignoring the stage filter itself). */
async function stageCountsFor(q: ParsedLeadQuery) {
  const base = leadRowsSql(Prisma.sql`${companyFilters(q)} AND ${categoryPredicate(q.category)}`);
  const rows = await prisma.$queryRaw<{ stage: LeadStage; n: bigint; bounced: bigint; not_interested: bigint }[]>`${base}
    SELECT stage, count(*) AS n, count(*) FILTER (WHERE bounced) AS bounced, count(*) FILTER (WHERE not_interested) AS not_interested
    FROM rows WHERE ${outerFilters(q, { stage: false, category: true })} GROUP BY stage`;
  const out = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0])) as Record<LeadStage, number>;
  for (const r of rows) out[r.stage] = Number(r.n);
  return out;
}

/** Stage counts and category counts, for the pills and tabs (and the lead_stage_counts tool). */
export async function leadStageCounts(actor: Actor, input: unknown = {}) {
  requireScope(actor, "read");
  const q = leadQuery.parse(input);
  const [stages, categories] = await Promise.all([stageCountsFor(q), leadCategoryCounts(q)]);
  return { stages, categories, total: Object.values(stages).reduce((a, b) => a + b, 0) };
}

/** Count per category tab under the current filters (not the category or stage filter). */
async function leadCategoryCounts(q: ParsedLeadQuery) {
  const apolloTags = await prisma.$queryRaw<{ tag: string }[]>`
    SELECT DISTINCT t AS tag FROM companies, unnest(tags) t WHERE deleted_at IS NULL AND t ~ '^apollo-[0-9]{4}-[0-9]{2}$' ORDER BY 1`;
  const cats = [
    { key: "all", label: "All" },
    ...LEAD_CATEGORIES.map(({ key, label }) => ({ key, label })),
    ...apolloTags.map((t) => ({ key: t.tag, label: apolloLabel(t.tag) })),
    { key: "uncategorised", label: "Uncategorised" },
  ];
  const cols = cats.map((c, i) => Prisma.sql`count(*) FILTER (WHERE ${categoryPredicate(c.key)}) AS ${Prisma.raw(`c${i}`)}`);
  const base = leadRowsSql(companyFilters(q));
  const [r] = await prisma.$queryRaw<Record<string, bigint>[]>`${base}
    SELECT ${Prisma.join(cols)} FROM rows co WHERE ${outerFilters(q, { stage: true, category: false })}`;
  return cats.map((c, i) => ({ ...c, count: Number(r?.[`c${i}`] ?? 0) }));
}

/** One company's lead row (same fields as the list). */
export async function getLeadRow(actor: Actor, companyId: string) {
  requireScope(actor, "read");
  const rows = await prisma.$queryRaw<LeadSqlRow[]>`${leadRowsSql(Prisma.sql`co.deleted_at IS NULL AND co.id = ${companyId}`)} SELECT *, 1::bigint AS total FROM rows`;
  if (!rows[0]) throw new AppError("not_found", "Company not found");
  return toLead(rows[0]);
}

/** Values for the Leads filters: countries, sources and the most used tags. */
export async function leadFacets(actor: Actor) {
  requireScope(actor, "read");
  const [countries, sources, tags] = await Promise.all([
    prisma.$queryRaw<{ v: string; n: bigint }[]>`SELECT country AS v, count(*) AS n FROM companies WHERE deleted_at IS NULL AND country IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
    prisma.$queryRaw<{ v: string; n: bigint }[]>`SELECT source AS v, count(*) AS n FROM companies WHERE deleted_at IS NULL AND source IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 50`,
    prisma.$queryRaw<{ v: string; n: bigint }[]>`SELECT t AS v, count(*) AS n FROM companies, unnest(tags) t WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 80`,
  ]);
  const out = (r: { v: string; n: bigint }[]) => r.map((x) => ({ value: x.v, count: Number(x.n) }));
  return { countries: out(countries), sources: out(sources), tags: out(tags) };
}
