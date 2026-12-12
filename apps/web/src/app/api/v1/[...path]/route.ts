import { NextResponse, type NextRequest } from "next/server";
import { AppError, requireAdmin, requireScope } from "@crm/core";
import { matchRoute } from "@/lib/api-router";
import { authenticate, clientIp, jsonError, rateLimit, sameOrigin, toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const m = matchRoute(req.method, path);
  if (!m) return jsonError(404, "not_found", `No route ${req.method} /api/v1/${path.join("/")}`);
  try {
    const auth = await authenticate(req);
    if (!auth) return jsonError(401, "unauthorized", "Sign in, or pass an API key as 'Authorization: Bearer <key>'");
    if (!rateLimit(`${auth.via}:${auth.actor.id ?? clientIp(req)}`, auth.via === "api_key" ? 120 : 600)) {
      return jsonError(429, "rate_limited", "Too many requests, slow down");
    }
    if (auth.via === "session" && req.method !== "GET" && !sameOrigin(req)) return jsonError(403, "forbidden", "Cross-origin request refused");
    requireScope(auth.actor, m.route.scope);
    if (m.route.adminOnly) requireAdmin(auth.actor, m.route.summary.toLowerCase());

    let body: unknown = undefined;
    if (req.method !== "GET" && req.method !== "DELETE") {
      const text = await req.text();
      body = text ? JSON.parse(text) : {};
      if (m.route.body) body = m.route.body.parse(body);
    }
    const result = await m.route.handler({ actor: auth.actor, params: m.params, query: req.nextUrl.searchParams, body, user: auth.user });
    return NextResponse.json(result ?? { ok: true });
  } catch (e) {
    if (e instanceof SyntaxError) return toErrorResponse(new AppError("bad_request", "Body is not valid JSON"));
    return toErrorResponse(e);
  }
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
