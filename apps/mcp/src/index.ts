import "./env";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { actorFromApiKey, AppError, type Actor } from "@crm/core";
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
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  if (url.pathname !== "/mcp") return send(res, 404, { error: "Not found. The MCP endpoint is /mcp" });

  // API key as a bearer token (or ?key= for clients that cannot set headers)
  const auth = req.headers.authorization;
  const key = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7) : url.searchParams.get("key");
  const actor = await actorFromApiKey(key).catch(() => null);
  if (!actor) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="logicsgrid-crm"');
    return send(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Missing or invalid API key" }, id: null });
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
