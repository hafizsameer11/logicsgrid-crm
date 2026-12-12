import { AppError } from "./errors";

export type Scope = "read" | "write" | "send";
export type ActorRole = "admin" | "member" | "claude";

/**
 * Who is performing an action. Every service function takes an Actor so the
 * same rules apply whether the call came from the web app, the REST API or
 * the MCP server.
 */
export interface Actor {
  type: "user" | "claude";
  /** user id for people, api key id for Claude */
  id: string | null;
  name: string;
  role: ActorRole;
  scopes: Scope[];
}

export const ALL_SCOPES: Scope[] = ["read", "write", "send"];

export function userActor(u: { id: string; name: string; role: ActorRole }): Actor {
  return { type: "user", id: u.id, name: u.name, role: u.role, scopes: ALL_SCOPES };
}

export function apiKeyActor(k: { id: string; name: string; role: ActorRole; scopes: string[] }): Actor {
  return {
    type: k.role === "claude" ? "claude" : "user",
    id: k.id,
    name: k.role === "claude" ? `Claude (${k.name})` : k.name,
    role: k.role,
    scopes: k.scopes.filter((s): s is Scope => (ALL_SCOPES as string[]).includes(s)),
  };
}

/** A system actor for seeds and scripts. */
export const systemActor: Actor = { type: "user", id: null, name: "system", role: "admin", scopes: ALL_SCOPES };

export function requireScope(actor: Actor, scope: Scope) {
  if (!actor.scopes.includes(scope)) throw new AppError("forbidden", `This key lacks the '${scope}' scope`);
}

export function requireAdmin(actor: Actor, what = "do this") {
  if (actor.role !== "admin" || actor.type !== "user") throw new AppError("forbidden", `Only an admin can ${what}`);
}
