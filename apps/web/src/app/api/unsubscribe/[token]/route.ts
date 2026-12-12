import { NextResponse } from "next/server";
import { unsubscribeByToken } from "@crm/core";

/** RFC 8058 one-click unsubscribe target (List-Unsubscribe-Post), also used by the landing page's button. */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const r = await unsubscribeByToken(token);
  const fromBrowserForm = (req.headers.get("accept") ?? "").includes("text/html");
  if (fromBrowserForm) return NextResponse.redirect(new URL(`/u/${token}?done=1`, req.url), 303);
  return NextResponse.json({ ok: r.ok }, { status: r.ok ? 200 : 404 });
}
