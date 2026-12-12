import { NextResponse } from "next/server";
import { zodToJsonSchema } from "zod-to-json-schema";
import { routes } from "@/lib/api-router";

export const dynamic = "force-static";

export function GET() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const op: Record<string, unknown> = {
      summary: r.summary,
      tags: [r.tag],
      "x-required-scope": r.scope,
      ...(r.adminOnly ? { "x-admin-only": true } : {}),
      parameters: params,
      responses: {
        "200": { description: "OK" },
        "400": { description: "Invalid input" },
        "401": { description: "Missing or bad credentials" },
        "403": { description: "Lacks scope or role" },
        "404": { description: "Not found" },
        "409": { description: "Duplicate (domain or email)" },
        "422": { description: "Business rule blocked the action" },
      },
    };
    if (r.body) {
      op.requestBody = { required: true, content: { "application/json": { schema: zodToJsonSchema(r.body, { target: "openApi3", $refStrategy: "none" }) } } };
    }
    if (r.query) {
      const js = zodToJsonSchema(r.query, { target: "openApi3", $refStrategy: "none" }) as { properties?: Record<string, unknown> };
      for (const [name, schema] of Object.entries(js.properties ?? {})) params.push({ name, in: "query", required: false, schema: schema as { type: string } });
    }
    paths[`/api/v1${r.path}`] = { ...(paths[`/api/v1${r.path}`] ?? {}), [r.method.toLowerCase()]: op };
  }
  return NextResponse.json({
    openapi: "3.0.3",
    info: {
      title: "LogicsGrid CRM API",
      version: "1.0.0",
      description:
        "One API for the web app, the MCP server and scripts. Authenticate with 'Authorization: Bearer <api key>'. Scopes: read, write, send. Sending, enrolling and deleting by non-admins create approval requests instead of acting.",
    },
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    security: [{ bearer: [] }],
    paths,
  });
}
