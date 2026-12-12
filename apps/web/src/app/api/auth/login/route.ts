import { NextResponse, type NextRequest } from "next/server";
import { login } from "@crm/core";
import { clientIp, jsonError, rateLimit, toErrorResponse } from "@/lib/http";
import { SESSION_COOKIE, cookieOptions } from "@/lib/session";

export async function POST(req: NextRequest) {
  if (!rateLimit(`login:${clientIp(req)}`, 10)) return jsonError(429, "rate_limited", "Too many attempts. Wait a minute.");
  try {
    const { email, password } = await req.json();
    const r = await login(String(email ?? ""), String(password ?? ""), { userAgent: req.headers.get("user-agent") ?? undefined, ip: clientIp(req) });
    const res = NextResponse.json({ needsTotp: r.needsTotp });
    res.cookies.set(SESSION_COOKIE, r.token, cookieOptions());
    return res;
  } catch (e) {
    return toErrorResponse(e);
  }
}
