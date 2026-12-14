/** Merge fields: {{first_name}}, {{company}}, {{city}}, {{custom_line}}, with fallbacks: {{first_name|there}}. */

export const MERGE_FIELDS = [
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "full_name", label: "Full name" },
  { key: "title", label: "Job title" },
  { key: "company", label: "Company" },
  { key: "domain", label: "Company domain" },
  { key: "city", label: "City" },
  { key: "country", label: "Country" },
  { key: "segment", label: "Segment" },
  { key: "custom_line", label: "Custom line" },
  { key: "sender_name", label: "Sender name" },
] as const;

export type MergeContext = Record<string, string | null | undefined>;

export interface MergeContact {
  firstName?: string | null;
  lastName?: string | null;
  title?: string | null;
  city?: string | null;
  customLine?: string | null;
  email?: string | null;
  company?: { name?: string | null; domain?: string | null; city?: string | null; country?: string | null; segment?: string | null } | null;
}

export function mergeContext(contact: MergeContact, extra: MergeContext = {}): MergeContext {
  return {
    first_name: contact.firstName,
    last_name: contact.lastName,
    full_name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || null,
    title: contact.title,
    company: contact.company?.name,
    domain: contact.company?.domain,
    city: contact.city || contact.company?.city,
    country: contact.company?.country,
    segment: contact.company?.segment,
    custom_line: contact.customLine,
    // camelCase spellings used in some templates: {{firstName}}, {{customLine}}
    firstname: contact.firstName,
    lastname: contact.lastName,
    fullname: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || null,
    customline: contact.customLine,
    ...extra,
  };
}

const TOKEN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|([^}]*))?\}\}/g;

export interface MergeResult {
  output: string;
  /** fields that resolved to nothing and had no fallback */
  missing: string[];
  /** fields not in the known list */
  unknown: string[];
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function applyMerge(template: string, ctx: MergeContext, opts: { html?: boolean } = {}): MergeResult {
  const missing = new Set<string>();
  const unknown = new Set<string>();
  const output = template.replace(TOKEN, (_m, key: string, fallback?: string) => {
    const k = key.toLowerCase();
    if (!(k in ctx)) unknown.add(k);
    const v = ctx[k];
    const value = v && String(v).trim() ? String(v).trim() : fallback !== undefined ? fallback.trim() : "";
    if (!value) missing.add(k);
    return opts.html ? escapeHtml(value) : value;
  });
  return { output, missing: [...missing], unknown: [...unknown] };
}

export function findMergeTokens(s: string): { key: string; fallback?: string }[] {
  return [...s.matchAll(TOKEN)].map((m) => ({ key: m[1]!.toLowerCase(), fallback: m[2] }));
}
