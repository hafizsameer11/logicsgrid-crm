import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { AppError, actorForUser, actorFromApiKey, sessionUser, type Actor } from "@crm/core";
import { SESSION_COOKIE } from "./session";

/* ---------- simple in-memory rate limit (per process; put Caddy/Cloudflare limits in front for more) ---------- */
const buckets = new Map<string, { tokens: number; at: number }>();
export function rateLimit(key: string, perMinute = 240): boolean {
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(key, b);
    return false;
  }
  b.tokens -= 1;
  buckets.set(key, b);
  if (buckets.size > 10_000) buckets.clear();
  return true;
}

export function clientIp(req: NextRequest) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

export function jsonError(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

export function toErrorResponse(e: unknown) {
  if (e instanceof AppError) return jsonError(e.status, e.code, e.message, e.details);
  if (e instanceof ZodError) {
    const first = e.issues[0];
    return jsonError(400, "bad_request", first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input", e.issues);
  }
  const code = (e as { code?: string })?.code;
  if (code === "P2002") return jsonError(409, "conflict", "That record already exists");
  if (code === "P2025") return jsonError(404, "not_found", "Record not found");
  console.error(e);
  return jsonError(500, "internal", "Something went wrong");
}

export interface Authed {
  actor: Actor;
  user: { id: string; email: string; name: string } | null;
  via: "session" | "api_key";
}

/** Session cookie (web app) or "Authorization: Bearer <api key>" (Claude, scripts). */
export async function authenticate(req: NextRequest): Promise<Authed | null> {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const actor = await actorFromApiKey(auth.slice(7));
    return actor ? { actor, user: null, via: "api_key" } : null;
  }
  const s = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!s) return null;
  return { actor: actorForUser(s.user), user: { id: s.user.id, email: s.user.email, name: s.user.name }, via: "session" };
}

/** Cookie-authenticated writes must come from our own origin. */
export function sameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from old browsers / server
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
