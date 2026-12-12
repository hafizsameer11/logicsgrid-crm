import { prisma } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { decrypt, encrypt } from "../crypto";
import { getSettings } from "./settings";
import { markContactUndeliverable } from "./bounces";

/**
 * Email verification through MillionVerifier or ZeroBounce. The API key is
 * stored encrypted under its own settings key and is never returned by any API.
 */
const KEY_SETTING = "verifierKeyEnc";

export type VerifyOutcome = "valid" | "risky" | "invalid";
export interface VerifyResult {
  outcome: VerifyOutcome;
  /** the provider's own wording, e.g. "ok", "catch_all", "invalid/mailbox_not_found" */
  note: string;
}

type Fetch = typeof fetch;

export async function setVerifierKey(actor: Actor, key: string | null) {
  requireAdmin(actor, "change the verification key");
  const k = key?.trim();
  await prisma.$transaction(async (tx) => {
    if (k) await tx.setting.upsert({ where: { key: KEY_SETTING }, create: { key: KEY_SETTING, value: encrypt(k) }, update: { value: encrypt(k) } });
    else await tx.setting.deleteMany({ where: { key: KEY_SETTING } });
    await logActivity(tx, actor, k ? "set_verifier_key" : "clear_verifier_key", "settings", null, null, null);
  });
  return { hasKey: !!k };
}

export async function verifierStatus(actor: Actor) {
  requireScope(actor, "read");
  const s = await getSettings();
  const row = await prisma.setting.findUnique({ where: { key: KEY_SETTING } });
  return { provider: s.verifierProvider, hasKey: !!row, requireVerifiedEmail: s.requireVerifiedEmail === "true", allowRiskyEmail: s.allowRiskyEmail === "true" };
}

async function verifierConfig() {
  const s = await getSettings();
  if (s.verifierProvider === "none") return null;
  const row = await prisma.setting.findUnique({ where: { key: KEY_SETTING } });
  if (!row) return null;
  return { provider: s.verifierProvider, key: decrypt(row.value) };
}

/** Map MillionVerifier's `result` field. */
export function mapMillionVerifier(body: { result?: string; subresult?: string; error?: string }): VerifyResult {
  if (body.error) throw new AppError("upstream", `MillionVerifier: ${body.error}`);
  const r = String(body.result ?? "").toLowerCase();
  const note = [r, body.subresult].filter(Boolean).join("/");
  if (r === "ok") return { outcome: "valid", note };
  if (r === "catch_all" || r === "unknown") return { outcome: "risky", note };
  if (r === "invalid" || r === "disposable") return { outcome: "invalid", note };
  throw new AppError("upstream", `MillionVerifier couldn't check this address (${note || "no result"})`);
}

/** Map ZeroBounce's `status` field. */
export function mapZeroBounce(body: { status?: string; sub_status?: string; error?: string }): VerifyResult {
  if (body.error) throw new AppError("upstream", `ZeroBounce: ${body.error}`);
  const r = String(body.status ?? "").toLowerCase();
  const note = [r, body.sub_status].filter(Boolean).join("/");
  if (r === "valid") return { outcome: "valid", note };
  if (r === "catch-all" || r === "catch_all" || r === "unknown") return { outcome: "risky", note };
  if (["invalid", "spamtrap", "abuse", "do_not_mail"].includes(r)) return { outcome: "invalid", note };
  throw new AppError("upstream", `ZeroBounce couldn't check this address (${note || "no result"})`);
}

export async function callVerifier(provider: string, key: string, email: string, f: Fetch = fetch): Promise<VerifyResult> {
  const url =
    provider === "millionverifier"
      ? `https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}&timeout=20`
      : `https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}&ip_address=`;
  let res: Response;
  try {
    res = await f(url, { signal: AbortSignal.timeout(35_000) });
  } catch (e) {
    throw new AppError("upstream", `Couldn't reach ${provider}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new AppError("upstream", `${provider} answered ${res.status}`);
  const body = (await res.json()) as Record<string, string>;
  return provider === "millionverifier" ? mapMillionVerifier(body) : mapZeroBounce(body);
}

/** Check one contact's address now and store the result. Invalid addresses stop all mail to the contact. */
export async function verifyContactEmail(actor: Actor, contactId: string, opts: { fetch?: Fetch } = {}) {
  requireScope(actor, "write");
  const c = await prisma.contact.findFirst({ where: { id: contactId, deletedAt: null } });
  if (!c) notFound("Contact");
  if (!c.email) throw new AppError("rule_violation", "This contact has no email address");
  const cfg = await verifierConfig();
  if (!cfg) throw new AppError("rule_violation", "Email verification isn't set up. Add a MillionVerifier or ZeroBounce key in Settings → Email verification.");
  const r = await callVerifier(cfg.provider, cfg.key, c.email, opts.fetch);
  // a bounce we saw ourselves beats a provider saying "valid"
  const status = c.emailStatus === "bounced" ? "bounced" : r.outcome;
  await prisma.$transaction(async (tx) => {
    await tx.contact.update({ where: { id: c.id }, data: { emailStatus: status, emailCheckedAt: new Date(), emailCheckNote: `${cfg.provider}: ${r.note}`.slice(0, 200) } });
    await logActivity(tx, actor, "verify_email", "contact", c.id, { emailStatus: c.emailStatus }, { emailStatus: status, provider: cfg.provider, result: r.note });
    if (status === "invalid" && c.emailStatus !== "invalid") await markContactUndeliverable(tx, actor, c.id, { status: "invalid", reason: `Address failed verification (${r.note})` });
  });
  return { contactId: c.id, email: c.email, emailStatus: status, result: r.note, provider: cfg.provider };
}

/**
 * The approval gate. Verifies the address if it hasn't been checked recently
 * (when a verifier is set up), then refuses anything that isn't safe to send to.
 */
export async function ensureSendable(actor: Actor, contactId: string, opts: { fetch?: Fetch } = {}) {
  const s = await getSettings();
  if (s.requireVerifiedEmail !== "true") return;
  let c = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
  const stale = !c.emailCheckedAt || Date.now() - c.emailCheckedAt.getTime() > Number(s.reverifyAfterDays) * 86_400_000;
  const cfg = await verifierConfig();
  if (cfg && c.email && c.emailStatus !== "bounced" && c.emailStatus !== "invalid" && stale) {
    await verifyContactEmail(actor, contactId, opts);
    c = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
  }
  const st = c.emailStatus;
  if (st === "valid") return;
  if (st === "risky" && s.allowRiskyEmail === "true") return;
  const why =
    st === "bounced" ? "this address bounced"
    : st === "invalid" ? `this address failed verification${c.emailCheckNote ? ` (${c.emailCheckNote})` : ""}`
    : st === "risky" ? `this address is risky${c.emailCheckNote ? ` (${c.emailCheckNote})` : ""} and risky addresses aren't allowed in Settings`
    : cfg ? "this address couldn't be verified"
    : "this address isn't verified. Add a verification key in Settings, or mark the contact's email as valid";
  throw new AppError("rule_violation", `Can't approve: ${why}.`, { emailStatus: st });
}
