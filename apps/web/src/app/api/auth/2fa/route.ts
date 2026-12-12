import { NextResponse, type NextRequest } from "next/server";
import QRCode from "qrcode";
import { beginTotpSetup, confirmTotpSetup, disableTotp } from "@crm/core";
import { authenticate, jsonError, sameOrigin, toErrorResponse } from "@/lib/http";

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticate(req);
    if (!auth?.user) return jsonError(401, "unauthorized", "Sign in first");
    if (!sameOrigin(req)) return jsonError(403, "forbidden", "Cross-origin request refused");
    const { action, code } = await req.json();
    if (action === "begin") {
      const { secret, uri } = await beginTotpSetup(auth.user.id);
      return NextResponse.json({ secret, qr: await QRCode.toDataURL(uri) });
    }
    if (action === "confirm") {
      await confirmTotpSetup(auth.user.id, String(code ?? ""));
      return NextResponse.json({ ok: true });
    }
    if (action === "disable") {
      await disableTotp(auth.user.id, String(code ?? ""));
      return NextResponse.json({ ok: true });
    }
    return jsonError(400, "bad_request", "Unknown action");
  } catch (e) {
    return toErrorResponse(e);
  }
}
