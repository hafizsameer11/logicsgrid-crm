import { NextResponse, type NextRequest } from "next/server";
import { changePassword } from "@crm/core";
import { authenticate, jsonError, sameOrigin, toErrorResponse } from "@/lib/http";

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticate(req);
    if (!auth?.user) return jsonError(401, "unauthorized", "Sign in first");
    if (!sameOrigin(req)) return jsonError(403, "forbidden", "Cross-origin request refused");
    const { current, next } = await req.json();
    await changePassword(auth.user.id, String(current ?? ""), String(next ?? ""));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return toErrorResponse(e);
  }
}
