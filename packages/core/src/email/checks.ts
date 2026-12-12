import type { Rendered } from "./render";

export type CheckLevel = "error" | "warning" | "ok";
export interface Check {
  id: string;
  level: CheckLevel;
  message: string;
}

/** Words and phrases that commonly push cold email into spam. Kept short on purpose: false positives annoy. */
export const SPAM_WORDS = [
  "100% free", "act now", "apply now", "as seen on", "buy now", "cash bonus", "click here", "click below",
  "congratulations", "dear friend", "double your", "earn money", "extra income", "free gift", "free trial",
  "guaranteed", "increase sales", "limited time", "make money", "no obligation", "no risk", "once in a lifetime",
  "order now", "risk-free", "special promotion", "this isn't spam", "urgent", "winner", "you have been selected",
  "100% satisfied", "best price", "cheap", "lowest price", "miracle", "no catch", "unsubscribe here",
];

export interface RecipientInfo {
  email?: string | null;
  unsubscribed: boolean;
  emailStatus: string;
}

export function extractLinks(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*href\s*=\s*"([^"]*)"/gi)].map((m) => m[1]!);
}

export function runStaticChecks(r: Rendered, recipient: RecipientInfo, opts: { isCold: boolean; hasMailbox: boolean }): Check[] {
  const checks: Check[] = [];
  const add = (id: string, level: CheckLevel, message: string) => checks.push({ id, level, message });

  // recipient hard rules
  if (!recipient.email) add("recipient", "error", "The contact has no email address.");
  else if (recipient.unsubscribed) add("recipient", "error", "The contact has unsubscribed. Emails to them are blocked.");
  else if (recipient.emailStatus === "bounced") add("recipient", "error", "The contact's email bounced. Emails to them are blocked.");
  else if (recipient.emailStatus === "invalid") add("recipient", "error", "The contact's email failed verification. Emails to them are blocked.");
  else if (recipient.emailStatus === "risky") add("recipient", "warning", "The contact's email is marked risky.");
  else if (recipient.emailStatus === "unverified") add("recipient", "warning", "The contact's email is unverified. It is checked when the email is approved.");
  else add("recipient", "ok", "Recipient can be emailed.");

  if (!opts.hasMailbox) add("mailbox", "error", "Pick a sending mailbox.");

  // subject
  const subj = r.subject.trim();
  if (!subj) add("subject", "error", "Subject is empty.");
  else if (subj.length > 60) add("subject", "warning", `Subject is ${subj.length} characters; keep it under 60.`);
  else if (subj === subj.toUpperCase() && /[A-Z]/.test(subj)) add("subject", "warning", "Subject is all capitals.");
  else add("subject", "ok", "Subject length is fine.");

  // body
  if (!r.text.trim()) add("body", "error", "The email body is empty.");

  // merge fields
  if (r.unknownFields.length) add("merge_unknown", "error", `Unknown merge fields: ${r.unknownFields.map((f) => `{{${f}}}`).join(", ")}.`);
  if (r.missingFields.length) add("merge_empty", "error", `Empty merge fields for this contact: ${r.missingFields.map((f) => `{{${f}}}`).join(", ")}. Add a fallback like {{first_name|there}}.`);
  else if (!r.unknownFields.length) add("merge", "ok", "All merge fields filled.");

  // links and images (the footer's unsubscribe link does not count)
  const links = extractLinks(r.innerHtml).filter((l) => l !== r.unsubscribeUrl);
  const bad = links.filter((l) => !/^(https?:\/\/[^\s"<>]+\.[^\s"<>]+|mailto:[^\s"<>]+@[^\s"<>]+)$/i.test(l));
  if (bad.length) add("links_malformed", "error", `Malformed links: ${bad.join(", ")}`);
  if (links.length > 3) add("link_count", "warning", `${links.length} links. Cold emails do best with 0 to 2.`);
  else if (opts.isCold && links.length > 2) add("link_count", "warning", `${links.length} links in a cold email. Keep it to 1 or 2.`);
  else add("link_count", "ok", `${links.length} link${links.length === 1 ? "" : "s"}.`);
  const images = (r.innerHtml.match(/<img\b/gi) ?? []).length;
  if (images) add("images", "warning", `${images} image${images === 1 ? "" : "s"}. Images hurt cold email deliverability.`);

  // spam words
  const hay = `${r.subject} ${r.text}`.toLowerCase();
  const hits = SPAM_WORDS.filter((w) => hay.includes(w));
  if (hits.length) add("spam_words", "warning", `Spam-trigger words: ${hits.join(", ")}.`);
  else add("spam_words", "ok", "No spam-trigger words found.");

  // footer
  if (opts.isCold && !r.footerPresent) add("unsubscribe", "error", "Missing unsubscribe line or business address. Set both in Settings.");
  else if (opts.isCold) add("unsubscribe", "ok", "Unsubscribe line and business address present.");

  return checks;
}

/** Network check: links that do not answer, or answer 4xx/5xx. Runs with short timeouts and never throws. */
export async function checkLinksReachable(html: string, skip: string[] = [], timeoutMs = 5000): Promise<Check[]> {
  const links = [...new Set(extractLinks(html))].filter((l) => /^https?:\/\//i.test(l) && !skip.includes(l)).slice(0, 10);
  if (!links.length) return [];
  const results = await Promise.all(
    links.map(async (url) => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        let res = await fetch(url, { method: "HEAD", redirect: "follow", signal: ctrl.signal });
        if (res.status === 405 || res.status === 403) res = await fetch(url, { method: "GET", redirect: "follow", signal: ctrl.signal });
        clearTimeout(t);
        return res.status >= 400 ? `${url} (HTTP ${res.status})` : null;
      } catch {
        return `${url} (no response)`;
      }
    }),
  );
  const broken = results.filter(Boolean) as string[];
  return broken.length
    ? [{ id: "links_broken", level: "warning", message: `Links that may be broken: ${broken.join(", ")}` }]
    : [{ id: "links_broken", level: "ok", message: "All links answer." }];
}

export function hasErrors(checks: Check[]) {
  return checks.some((c) => c.level === "error");
}
