import { NextResponse, type NextRequest } from "next/server";
import { login, setupFirstAdmin } from "@crm/core";
import { clientIp, jsonError, rateLimit, toErrorResponse } from "@/lib/http";
import { SESSION_COOKIE, cookieOptions } from "@/lib/session";

/** Creates the first admin account. Refused once any user exists. */
export async function POST(req: NextRequest) {
  if (!rateLimit(`setup:${clientIp(req)}`, 5)) return jsonError(429, "rate_limited", "Too many attempts");
  try {
    const body = await req.json();
    const u = await setupFirstAdmin(body);
    const r = await login(u.email, String(body.password));
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, r.token, cookieOptions());
    return res;
  } catch (e) {
    return toErrorResponse(e);
  }
}
