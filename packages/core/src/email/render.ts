import { createHmac } from "node:crypto";
import { convert } from "html-to-text";
import type { Settings } from "../services/settings";
import { applyMerge, mergeContext, type MergeContact } from "./merge";

export interface RenderInput {
  subject: string;
  bodyHtml: string;
  mode: "rich" | "plain";
  isCold: boolean;
  contact: MergeContact & { id: string; email?: string | null };
  mailbox?: { address: string; fromName?: string | null; signatureHtml?: string | null } | null;
  settings: Settings;
  inReplyTo?: { messageIdHeader?: string | null; references?: string | null } | null;
}

export interface Rendered {
  subject: string;
  html: string;
  text: string;
  /** body only (no wrapper), for previews */
  innerHtml: string;
  headers: Record<string, string>;
  unsubscribeUrl: string;
  missingFields: string[];
  unknownFields: string[];
  footerPresent: boolean;
}

function unsubSecret() {
  return process.env.UNSUBSCRIBE_SECRET || process.env.ENCRYPTION_KEY || "dev-unsubscribe-secret";
}

export function unsubscribeToken(contactId: string) {
  const sig = createHmac("sha256", unsubSecret()).update(contactId).digest("base64url").slice(0, 22);
  return `${Buffer.from(contactId).toString("base64url")}.${sig}`;
}

export function verifyUnsubscribeToken(token: string): string | null {
  const [idPart, sig] = token.split(".");
  if (!idPart || !sig) return null;
  const id = Buffer.from(idPart, "base64url").toString("utf8");
  return unsubscribeToken(id) === token ? id : null;
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Plain-text body (as typed in plain mode) to minimal HTML paragraphs. */
export function plainToHtml(text: string) {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function htmlToText(html: string) {
  return convert(html, {
    wordwrap: 78,
    selectors: [
      { selector: "a", options: { hideLinkHrefIfSameAsText: true } },
      { selector: "h1", options: { uppercase: false } },
      { selector: "h2", options: { uppercase: false } },
      { selector: "h3", options: { uppercase: false } },
    ],
  }).trim();
}

/** Inline styles so Gmail/Outlook render the simple HTML consistently. No images, no tracking pixel. */
function inlineStyle(html: string) {
  return html
    .replace(/<p>/g, '<p style="margin:0 0 12px 0;">')
    .replace(/<ul>/g, '<ul style="margin:0 0 12px 0;padding-left:20px;">')
    .replace(/<ol>/g, '<ol style="margin:0 0 12px 0;padding-left:20px;">')
    .replace(/<h2>/g, '<h2 style="font-size:16px;font-weight:600;margin:0 0 8px 0;">')
    .replace(/<a\b([^>]*)>/gi, (tag, attrs: string) => {
      // links styled by the author (buttons) keep their own look; only plain links get the default colour
      if (/\sstyle\s*=/i.test(attrs)) return tag;
      return `<a style="color:#1a56db;"${attrs}>`;
    });
}

export function renderEmail(input: RenderInput): Rendered {
  const { settings, contact } = input;
  const ctx = mergeContext(contact, { sender_name: input.mailbox?.fromName ?? settings.businessName });
  const subj = applyMerge(input.subject, ctx);
  const rawBody = input.mode === "plain" && !/<[a-z][\s\S]*>/i.test(input.bodyHtml) ? plainToHtml(input.bodyHtml) : input.bodyHtml;
  const body = applyMerge(rawBody, ctx, { html: true });

  const base = settings.publicBaseUrl.replace(/\/$/, "");
  const token = unsubscribeToken(contact.id);
  const unsubscribeUrl = `${base}/u/${token}`;
  const oneClickUrl = `${base}/api/unsubscribe/${token}`;

  const parts: string[] = [body.output];
  const sig = input.mailbox?.signatureHtml?.trim();
  if (sig) parts.push(`<div style="margin-top:16px;">${sig}</div>`);

  let footerPresent = !input.isCold;
  if (input.isCold) {
    const unsubLine = escapeHtml(settings.unsubscribeText).replace(
      /\{\{\s*unsubscribe_url\s*\}\}/g,
      `<a href="${unsubscribeUrl}">${unsubscribeUrl}</a>`,
    );
    const address = settings.businessAddress.trim();
    footerPresent = !!address && !!settings.unsubscribeText.trim();
    parts.push(
      `<div style="margin-top:24px;font-size:12px;color:#6b7280;"><p style="margin:0 0 4px 0;">${unsubLine}</p>${
        address ? `<p style="margin:0;">${escapeHtml(settings.businessName)}, ${escapeHtml(address)}</p>` : ""
      }</div>`,
    );
  }
  const innerHtml = inlineStyle(parts.join(""));
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:0;"><div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#111827;max-width:600px;">${innerHtml}</div></body></html>`;

  const headers: Record<string, string> = {};
  if (input.isCold) {
    const mailto = settings.unsubscribeMailto || input.mailbox?.address;
    headers["List-Unsubscribe"] = [mailto ? `<mailto:${mailto}?subject=unsubscribe>` : null, `<${oneClickUrl}>`].filter(Boolean).join(", ");
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  if (input.inReplyTo?.messageIdHeader) {
    headers["In-Reply-To"] = input.inReplyTo.messageIdHeader;
    headers["References"] = [input.inReplyTo.references, input.inReplyTo.messageIdHeader].filter(Boolean).join(" ");
  }

  return {
    subject: subj.output,
    html,
    text: htmlToText(innerHtml),
    innerHtml,
    headers,
    unsubscribeUrl,
    missingFields: [...new Set([...subj.missing, ...body.missing])],
    unknownFields: [...new Set([...subj.unknown, ...body.unknown])],
    footerPresent,
  };
}
