import "./env";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { actorFromApiKey, AppError, exchangeToken, OAuthError, registerClient, validateAuthorizeRequest, type Actor } from "@crm/core";
import { tools } from "./tools";

const PORT = Number(process.env.MCP_PORT ?? 3001);

function buildServer(actor: Actor) {
  const server = new McpServer(
    { name: "logicsgrid-crm", version: "1.0.0" },
    {
      instructions:
        "LogicsGrid CRM: an outreach CRM for a white-label web and AI agency selling to agencies in the UK, US, Australia and New Zealand. " +
        "You can search, create and edit leads, add notes and tasks, move deals, and draft emails. Every email you write goes to an admin approval queue; you can never send or approve. " +
        "Deletes become approval requests. Every action is logged as Claude.",
    },
  );
  for (const t of tools) {
    server.registerTool(t.name, { description: t.description, inputSchema: t.input }, async (args: Record<string, unknown>) => {
      try {
        const result = await t.run(actor, args);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
      } catch (e) {
        const msg = e instanceof AppError ? `${e.code}: ${e.message}${e.details ? ` ${JSON.stringify(e.details)}` : ""}` : e instanceof Error ? e.message : String(e);
        return { isError: true, content: [{ type: "text" as const, text: msg }] };
      }
    });
  }
  return server;
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1024 * 1024) throw new Error("Body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** This server's public origin, e.g. https://mcp.logicsgrid.org (MCP_PUBLIC_URL wins over proxy headers). */
function origin(req: IncomingMessage) {
  if (process.env.MCP_PUBLIC_URL) return process.env.MCP_PUBLIC_URL.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0]!.trim();
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? `localhost:${PORT}`).split(",")[0]!.trim();
  return `${proto}://${host}`;
}

function webBase() {
  return (process.env.PUBLIC_BASE_URL ?? "http://localhost:3100").replace(/\/$/, "");
}

function cors(res: ServerResponse) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "authorization, content-type, mcp-protocol-version");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
}

function oauthFail(res: ServerResponse, e: unknown) {
  if (e instanceof OAuthError) return send(res, e.status, { error: e.error, error_description: e.description });
  console.error(e);
  return send(res, 500, { error: "server_error", error_description: "Something went wrong" });
}

/** OAuth discovery, registration, authorize redirect and token endpoints. Returns true if it handled the request. */
async function handleOAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const base = origin(req);
  const p = url.pathname;
  if (p.startsWith("/.well-known/oauth-protected-resource")) {
    send(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], resource_name: "LogicsGrid CRM" });
    return true;
  }
  if (p.startsWith("/.well-known/oauth-authorization-server") || p.startsWith("/.well-known/openid-configuration")) {
    send(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["crm"],
    });
    return true;
  }
  if (p === "/register" && req.method === "POST") {
    try {
      const raw = await readRaw(req);
      send(res, 201, await registerClient(raw ? JSON.parse(raw) : {}));
    } catch (e) {
      oauthFail(res, e instanceof SyntaxError ? new OAuthError("invalid_client_metadata", "Body must be JSON") : e);
    }
    return true;
  }
  if (p === "/authorize" && req.method === "GET") {
    const q = Object.fromEntries(url.searchParams) as Record<string, string>;
    try {
      const v = await validateAuthorizeRequest(q);
      if (v.error) {
        const back = new URL(q.redirect_uri!);
        back.searchParams.set("error", v.error);
        if (v.description) back.searchParams.set("error_description", v.description);
        if (q.state) back.searchParams.set("state", q.state);
        res.writeHead(302, { location: back.toString() }).end();
        return true;
      }
      // the consent screen lives in the web app, where the person is signed in
      const consent = new URL(`${webBase()}/oauth/authorize`);
      for (const k of ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"]) if (q[k]) consent.searchParams.set(k, q[k]!);
      res.writeHead(302, { location: consent.toString() }).end();
    } catch (e) {
      if (e instanceof OAuthError) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end(`Can't sign in: ${e.description}`);
      } else oauthFail(res, e);
    }
    return true;
  }
  if (p === "/token" && req.method === "POST") {
    try {
      const raw = await readRaw(req);
      const ct = String(req.headers["content-type"] ?? "");
      const form: Record<string, string> = ct.includes("application/json") ? JSON.parse(raw || "{}") : Object.fromEntries(new URLSearchParams(raw));
      const basic = req.headers.authorization;
      if (basic?.toLowerCase().startsWith("basic ")) {
        const [id, secret] = Buffer.from(basic.slice(6), "base64").toString("utf8").split(":");
        form.client_id ??= decodeURIComponent(id ?? "");
        form.client_secret ??= decodeURIComponent(secret ?? "");
      }
      res.setHeader("cache-control", "no-store");
      send(res, 200, await exchangeToken(form));
    } catch (e) {
      oauthFail(res, e);
    }
    return true;
  }
  return false;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 5 * 1024 * 1024) throw new Error("Body too large");
    chunks.push(c as Buffer);
  }
  const s = Buffer.concat(chunks).toString("utf8");
  return s ? JSON.parse(s) : undefined;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  cors(res);
  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  if (await handleOAuth(req, res, url)) return;
  if (url.pathname !== "/mcp") return send(res, 404, { error: "Not found. The MCP endpoint is /mcp" });

  // OAuth access token or API key, only as an Authorization: Bearer header (keys in URLs end up in logs)
  const auth = req.headers.authorization;
  const key = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7) : null;
  const actor = await actorFromApiKey(key).catch(() => null);
  if (!actor) {
    res.setHeader("WWW-Authenticate", `Bearer realm="logicsgrid-crm", resource_metadata="${origin(req)}/.well-known/oauth-protected-resource"`);
    const msg = url.searchParams.has("key")
      ? "Keys in the URL are no longer accepted. Connect with sign-in (OAuth), or send the key as an Authorization: Bearer header."
      : "Sign in required";
    return send(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: msg }, id: null });
  }

  if (req.method !== "POST") {
    // stateless server: no server-initiated streams
    res.writeHead(405, { allow: "POST" }).end();
    return;
  }

  try {
    const body = await readBody(req);
    const server = buildServer(actor);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});

httpServer.listen(PORT, () => {
  console.log(`LogicsGrid CRM MCP server on http://localhost:${PORT}/mcp`);
});
