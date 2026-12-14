import { z } from "zod";

export const STAGES = ["new", "researched", "contacted", "replied", "meeting", "proposal", "won", "lost"] as const;
export const EMAIL_STATUSES = ["unverified", "valid", "risky", "invalid", "bounced"] as const;
export const PLATFORMS = ["wordpress", "webflow", "shopify", "wix", "squarespace", "framer", "custom", "other"] as const;
export const OUTSOURCING_SIGNALS = ["unknown", "likely", "in_house", "says_no"] as const;
export const RESEARCH_STATUSES = ["not_started", "in_progress", "done"] as const;
export const LOST_REASONS = ["not_interested", "no_budget", "wrong_fit", "no_response", "bad_email", "competitor", "unsubscribed", "other"] as const;
export const EMAIL_SOURCES = ["apollo", "website", "guessed", "linkedin", "referral", "other"] as const;

const optStr = z
  .string()
  .trim()
  .transform((s) => (s === "" ? null : s))
  .nullish();

/** Normalise a domain or URL to a bare lowercase host without www. */
export function normalizeDomain(input: string): string {
  let s = input.trim().toLowerCase();
  if (!s) return s;
  if (s.includes("@")) s = s.split("@").pop()!;
  s = s.replace(/^[a-z]+:\/\//, "");
  s = s.split("/")[0]!.split("?")[0]!.split("#")[0]!;
  s = s.replace(/:\d+$/, "").replace(/^www\./, "").replace(/\.$/, "");
  return s;
}

export const domainSchema = z
  .string()
  .min(1, "Domain is required")
  .transform(normalizeDomain)
  .refine((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d), "Not a valid domain");

const optDomain = z
  .string()
  .trim()
  .transform((s) => (s === "" ? null : s))
  .nullish()
  .pipe(domainSchema.nullish());

const optEmail = z
  .string()
  .trim()
  .toLowerCase()
  .email("Not a valid email")
  .nullish()
  .or(z.literal("").transform(() => null));

/** A flat object of extra fields; values are kept as given (strings, numbers, booleans). */
const customFields = z
  .record(z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .refine((o) => Object.keys(o).length <= 50, "At most 50 custom fields")
  .refine((o) => JSON.stringify(o).length <= 20000, "Custom fields are too large");

export const companyInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  /** optional: leads without a website are allowed */
  domain: optDomain,
  segment: optStr,
  country: optStr,
  city: optStr,
  size: optStr,
  fitScore: z.coerce.number().int().min(0).max(100).nullish(),
  status: z.string().trim().min(1).optional(),
  source: optStr,
  website: optStr,
  tags: z.array(z.string().trim().min(1)).optional(),
  sharedEmail: optEmail,
  phone: optStr,
  linkedinUrl: optStr,
  teamSize: z.coerce.number().int().min(0).max(1_000_000).nullish(),
  platform: z.enum(PLATFORMS).nullish().or(z.literal("").transform(() => null)),
  outsourcingSignal: z.enum(OUTSOURCING_SIGNALS).optional(),
  isCompetitor: z.boolean().optional(),
  researchStatus: z.enum(RESEARCH_STATUSES).optional(),
  researchedAt: z.coerce.date().nullish(),
  customFields: customFields.optional(),
});
export const companyUpdate = companyInput.partial();

export const contactInput = z.object({
  companyId: z.string().nullish(),
  firstName: optStr,
  lastName: optStr,
  title: optStr,
  email: optEmail,
  emailStatus: z.enum(EMAIL_STATUSES).optional(),
  emailSource: z.enum(EMAIL_SOURCES).nullish().or(z.literal("").transform(() => null)),
  isDecisionMaker: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
  phone: optStr,
  linkedinUrl: optStr,
  linkedinStatus: optStr,
  city: optStr,
  timezone: optStr,
  customLine: optStr,
  unsubscribed: z.boolean().optional(),
});
export const contactUpdate = contactInput.partial();

export const dealInput = z.object({
  companyId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  stage: z.enum(STAGES).optional(),
  value: z.coerce.number().int().min(0).nullish(),
  currency: z.string().length(3).optional(),
  owner: optStr,
  nextStep: optStr,
  nextStepDate: z.coerce.date().nullish(),
  lostReason: z.enum(LOST_REASONS).nullish(),
});
export const dealUpdate = dealInput.partial().omit({ companyId: true });

export const taskInput = z
  .object({
    text: z.string().trim().min(1).max(2000),
    dueAt: z.coerce.date().nullish(),
    contactId: z.string().nullish(),
    dealId: z.string().nullish(),
    companyId: z.string().nullish(),
  })
  .refine((t) => t.contactId || t.dealId || t.companyId, "A task must belong to a contact, deal or company");

export const noteInput = z
  .object({
    text: z.string().trim().min(1).max(20000),
    contactId: z.string().nullish(),
    dealId: z.string().nullish(),
    companyId: z.string().nullish(),
  })
  .refine((t) => t.contactId || t.dealId || t.companyId, "A note must belong to a contact, deal or company");

export const leadSearch = z.object({
  q: z.string().optional(),
  segment: z.string().optional(),
  country: z.string().optional(),
  stage: z.enum(STAGES).optional(),
  minFit: z.coerce.number().int().optional(),
  /** only companies with no fit score yet */
  unscored: z.preprocess((v) => v === "true" || v === "1" || v === true, z.boolean()).optional(),
  emailStatus: z.enum(EMAIL_STATUSES).optional(),
  tag: z.string().optional(),
  researchStatus: z.enum(RESEARCH_STATUSES).optional(),
  outsourcingSignal: z.enum(OUTSOURCING_SIGNALS).optional(),
  platform: z.string().optional(),
  /** "exclude" hides competitors, "only" shows just them; default shows all */
  competitors: z.enum(["include", "exclude", "only"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type LeadSearch = z.input<typeof leadSearch>;

/** One row of a lead import: a company plus an optional contact. */
export const importRow = z.object({
  companyName: z.string().trim().optional(),
  domain: z.string().trim().optional(),
  website: z.string().trim().optional(),
  segment: z.string().trim().optional(),
  country: z.string().trim().optional(),
  city: z.string().trim().optional(),
  size: z.string().trim().optional(),
  fitScore: z.union([z.string(), z.number()]).optional(),
  source: z.string().trim().optional(),
  tags: z.union([z.string(), z.array(z.string())]).optional(),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
  fullName: z.string().trim().optional(),
  title: z.string().trim().optional(),
  email: z.string().trim().optional(),
  linkedinUrl: z.string().trim().optional(),
  customLine: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  emailSource: z.string().trim().optional(),
  decisionMaker: z.union([z.string(), z.boolean()]).optional(),
  // company extras
  companyPhone: z.string().trim().optional(),
  sharedEmail: z.string().trim().optional(),
  companyLinkedinUrl: z.string().trim().optional(),
  teamSize: z.union([z.string(), z.number()]).optional(),
  platform: z.string().trim().optional(),
  outsourcingSignal: z.string().trim().optional(),
  competitor: z.union([z.string(), z.boolean()]).optional(),
});
export type ImportRow = z.infer<typeof importRow>;

export const templateInput = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(["email", "snippet"]).default("email"),
  subject: z.string().default(""),
  bodyHtml: z.string().default(""),
  mode: z.enum(["rich", "plain"]).default("rich"),
});

export const draftInput = z.object({
  contactId: z.string().min(1),
  mailboxId: z.string().nullish(),
  templateId: z.string().nullish(),
  subject: z.string().max(300).default(""),
  bodyHtml: z.string().default(""),
  mode: z.enum(["rich", "plain"]).default("rich"),
  isCold: z.boolean().default(true),
  inReplyToId: z.string().nullish(),
  /** preferred earliest send time (ISO); the approver can change it */
  scheduledAt: z.coerce.date().nullish(),
});
export const draftUpdate = draftInput.partial().omit({ contactId: true });

export const mailboxInput = z.object({
  address: z.string().trim().toLowerCase().email(),
  fromName: optStr,
  smtpHost: z.string().default("smtp.hostinger.com"),
  smtpPort: z.coerce.number().int().default(465),
  smtpSecure: z.boolean().default(true),
  imapHost: z.string().default("imap.hostinger.com"),
  imapPort: z.coerce.number().int().default(993),
  username: z.string().trim().min(1),
  password: z.string().min(1),
  signatureHtml: z.string().default(""),
  dailyCap: z.coerce.number().int().min(1).max(500).default(30),
  warmupEnabled: z.boolean().default(true),
  warmupStartCap: z.coerce.number().int().min(1).max(500).default(5),
  warmupIncrement: z.coerce.number().int().min(0).max(100).default(2),
  timezone: z.string().default("Europe/London").refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone"),
  windowStart: z.string().regex(/^\d{1,2}:\d{2}$/, "Use HH:MM").default("00:00"),
  windowEnd: z.string().regex(/^\d{1,2}:\d{2}$/, "Use HH:MM").default("23:59"),
  sendDays: z.array(z.coerce.number().int().min(1).max(7)).min(1).default([1, 2, 3, 4, 5, 6, 7]),
  minGapMinutes: z.coerce.number().int().min(0).max(240).default(4),
  maxGapMinutes: z.coerce.number().int().min(0).max(480).default(9),
  paused: z.boolean().default(false),
  active: z.boolean().default(true),
});
export const mailboxUpdate = mailboxInput.partial();

/** limit/offset for list endpoints; every list returns { items, total, limit, offset } */
export const pageInput = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PageInput = z.input<typeof pageInput>;
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
