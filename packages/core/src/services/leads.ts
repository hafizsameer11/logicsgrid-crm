import { z } from "zod";
import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { AppError } from "../errors";
import { logActivity } from "../activity";
import { companyInput, contactInput, importRow, normalizeDomain, type ImportRow } from "../validation";

/** Create a company (or reuse one with the same domain) plus an optional contact and a "new" deal. */
export const createLeadInput = z.object({
  company: companyInput,
  contact: contactInput.omit({ companyId: true }).optional(),
  createDeal: z.boolean().default(true),
});

export async function createLead(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = createLeadInput.parse(input);
  return prisma.$transaction(async (tx) => {
    let company = await tx.company.findUnique({ where: { domain: data.company.domain } });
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
    const domain = rawDomain ? normalizeDomain(rawDomain) : "";
    if (!domain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
      result.errors.push({ row: i + 1, message: "No usable domain (need a domain, website, or business email)" });
      continue;
    }
    if (email && !z.string().email().safeParse(email).success) {
      result.errors.push({ row: i + 1, message: `Invalid email: ${email}` });
      continue;
    }
    try {
      await prisma.$transaction(async (tx) => {
        let companyId = seenDomains.get(domain);
        if (!companyId) {
          const existing = await tx.company.findUnique({ where: { domain } });
          const fit = r.fitScore === undefined || r.fitScore === "" ? undefined : Math.max(0, Math.min(100, Math.round(Number(r.fitScore))));
          const tags = typeof r.tags === "string" ? r.tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean) : r.tags;
          const fields = {
            name: r.companyName || domain,
            segment: r.segment || null,
            country: r.country || null,
            city: r.city || null,
            size: r.size || null,
            fitScore: Number.isFinite(fit) ? fit : null,
            source: r.source || opts.source || "import",
            website: r.website || null,
            tags: tags ?? [],
          };
          if (existing && !existing.deletedAt) {
            // fill blanks only
            const patch: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(fields)) {
              const cur = (existing as Record<string, unknown>)[k];
              if ((cur === null || cur === "" || (Array.isArray(cur) && cur.length === 0)) && v !== null && !(Array.isArray(v) && v.length === 0)) patch[k] = v;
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
              : await tx.company.create({ data: { domain, ...fields } });
            await logActivity(tx, actor, "import", "company", company.id, null, company);
            if (createDeals) {
              const deal = await tx.deal.create({ data: { companyId: company.id, title: company.name, stage: "new" } });
              await logActivity(tx, actor, "create", "deal", deal.id, null, deal);
            }
            companyId = company.id;
            result.companiesCreated++;
          }
          seenDomains.set(domain, companyId);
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
