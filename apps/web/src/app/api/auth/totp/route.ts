import { NextResponse, type NextRequest } from "next/server";
import { verifyLoginTotp } from "@crm/core";
import { clientIp, jsonError, rateLimit, toErrorResponse } from "@/lib/http";
import { SESSION_COOKIE } from "@/lib/session";

export async function POST(req: NextRequest) {
  if (!rateLimit(`totp:${clientIp(req)}`, 10)) return jsonError(429, "rate_limited", "Too many attempts. Wait a minute.");
  try {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (!token) return jsonError(401, "unauthorized", "Sign in first");
    const { code } = await req.json();
    await verifyLoginTotp(token, String(code ?? ""));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return toErrorResponse(e);
  }
}
