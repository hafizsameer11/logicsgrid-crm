import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db";
import { type Actor, apiKeyActor, ALL_SCOPES, requireAdmin } from "../actor";
import { AppError } from "../errors";
import { logActivity } from "../activity";
import { randomToken, safeEqual, sha256 } from "../crypto";

/**
 * A small OAuth 2.1 authorization server for the MCP endpoint, so Claude can
 * connect with a normal sign-in instead of a key in the URL.
 *  - dynamic client registration (RFC 7591)
 *  - authorization code with PKCE S256 only
 *  - short-lived access tokens, rotating refresh tokens
 * Every grant is tied to an API key with the Claude role, listed in Settings;
 * revoking that key revokes the tokens.
 */

const ACCESS_TTL_MS = 60 * 60_000; // 1 hour
const REFRESH_TTL_MS = 90 * 86_400_000; // 90 days
const CODE_TTL_MS = 5 * 60_000;

export class OAuthError extends Error {
  constructor(public error: string, public description: string, public status = 400) {
    super(description);
  }
}

const redirectUri = z
  .string()
  .url()
  .refine((u) => {
    const x = new URL(u);
    return x.protocol === "https:" || (x.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(x.hostname));
  }, "Redirect URIs must use https (or http on localhost)");

export const registerInput = z.object({
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(redirectUri).min(1).max(10),
  token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(),
});

export async function registerClient(input: unknown) {
  const p = registerInput.safeParse(input);
  if (!p.success) throw new OAuthError("invalid_client_metadata", p.error.issues[0]?.message ?? "Invalid client metadata");
  const method = p.data.token_endpoint_auth_method ?? "none";
  const clientId = `lgc_client_${randomToken(12)}`;
  const secret = method === "none" ? null : randomToken(24);
  await prisma.oAuthClient.create({
    data: { clientId, secretHash: secret ? sha256(secret) : null, name: p.data.client_name || "MCP client", redirectUris: p.data.redirect_uris },
  });
  return {
    client_id: clientId,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: p.data.client_name || "MCP client",
    redirect_uris: p.data.redirect_uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
}

export async function getOAuthClient(clientId: string | null | undefined) {
  if (!clientId) return null;
  return prisma.oAuthClient.findUnique({ where: { clientId } });
}

/** Checks the parts of an authorization request that must be right before showing anyone a consent screen. */
export async function validateAuthorizeRequest(q: Record<string, string | undefined>) {
  const client = await getOAuthClient(q.client_id);
  if (!client) throw new OAuthError("invalid_client", "Unknown client. Remove the connector in Claude and add it again.");
  if (!q.redirect_uri || !client.redirectUris.includes(q.redirect_uri)) throw new OAuthError("invalid_request", "This redirect address isn't registered for the client.");
  // from here on, errors can go back to the client's redirect URI
  if (q.response_type !== "code") return { client, error: "unsupported_response_type" as const };
  if (!q.code_challenge || (q.code_challenge_method ?? "plain") !== "S256") return { client, error: "invalid_request" as const, description: "PKCE with S256 is required" };
  return { client, error: null };
}

/** The signed-in admin agreed: issue a one-time code. */
export async function createAuthorizationCode(actor: Actor, q: { client_id: string; redirect_uri: string; code_challenge: string; scope?: string | null }) {
  requireAdmin(actor, "connect Claude");
  const code = randomToken(32);
  await prisma.$transaction(async (tx) => {
    await tx.oAuthCode.create({
      data: {
        codeHash: sha256(code),
        clientId: q.client_id,
        userId: actor.id!,
        redirectUri: q.redirect_uri,
        codeChallenge: q.code_challenge,
        scope: q.scope ?? null,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    await logActivity(tx, actor, "authorize", "oauth_client", q.client_id, null, { redirectUri: q.redirect_uri });
  });
  return code;
}

function pkceS256(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

async function authenticateClient(clientId: string | undefined, clientSecret: string | undefined) {
  const client = await getOAuthClient(clientId);
  if (!client) throw new OAuthError("invalid_client", "Unknown client", 401);
  if (client.secretHash && (!clientSecret || !safeEqual(sha256(clientSecret), client.secretHash))) throw new OAuthError("invalid_client", "Bad client credentials", 401);
  return client;
}

async function issueTokens(apiKeyId: string) {
  const access = `lgo_${randomToken(32)}`;
  const refresh = `lgr_${randomToken(32)}`;
  const now = Date.now();
  await prisma.oAuthToken.create({
    data: {
      apiKeyId,
      accessHash: sha256(access),
      refreshHash: sha256(refresh),
      accessExpiresAt: new Date(now + ACCESS_TTL_MS),
      refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
    },
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: "crm" };
}

export async function exchangeToken(form: Record<string, string | undefined>) {
  const client = await authenticateClient(form.client_id, form.client_secret);
  if (form.grant_type === "authorization_code") {
    if (!form.code || !form.code_verifier) throw new OAuthError("invalid_request", "code and code_verifier are required");
    const row = await prisma.oAuthCode.findUnique({ where: { codeHash: sha256(form.code) } });
    if (!row || row.clientId !== client.clientId || row.usedAt || row.expiresAt < new Date()) throw new OAuthError("invalid_grant", "The code is invalid or expired");
    if (form.redirect_uri && form.redirect_uri !== row.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match");
    if (!safeEqual(pkceS256(form.code_verifier), row.codeChallenge)) throw new OAuthError("invalid_grant", "PKCE check failed");
    const used = await prisma.oAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count) throw new OAuthError("invalid_grant", "The code was already used");
    const user = await prisma.user.findUnique({ where: { id: row.userId } });
    if (!user || user.disabledAt || user.role !== "admin") throw new OAuthError("invalid_grant", "The person who approved this can no longer do so");
    // one Claude key per client and person: reconnecting reuses it
    let key = await prisma.apiKey.findFirst({ where: { oauthClientId: client.clientId, createdById: user.id, revokedAt: null } });
    if (!key) {
      key = await prisma.apiKey.create({
        data: {
          name: `${client.name} (signed in)`,
          prefix: `lgc_oauth_${randomToken(6)}`,
          keyHash: sha256(randomToken(32)), // never handed out: access is through OAuth tokens only
          scopes: ["read", "write"],
          role: "claude",
          createdById: user.id,
          oauthClientId: client.clientId,
        },
      });
    }
    return issueTokens(key.id);
  }
  if (form.grant_type === "refresh_token") {
    if (!form.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
    const t = await prisma.oAuthToken.findUnique({ where: { refreshHash: sha256(form.refresh_token) }, include: { apiKey: true } });
    if (!t || t.revokedAt || t.refreshExpiresAt < new Date() || t.apiKey.revokedAt || t.apiKey.oauthClientId !== client.clientId) {
      throw new OAuthError("invalid_grant", "The refresh token is invalid or expired");
    }
    const rotated = await prisma.oAuthToken.updateMany({ where: { id: t.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!rotated.count) throw new OAuthError("invalid_grant", "The refresh token was already used");
    return issueTokens(t.apiKeyId);
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

/** Resolve an OAuth access token to the Claude actor of its key. */
export async function actorFromAccessToken(token: string): Promise<Actor | null> {
  if (!token.startsWith("lgo_")) return null;
  const t = await prisma.oAuthToken.findUnique({ where: { accessHash: sha256(token) }, include: { apiKey: true } });
  if (!t || t.revokedAt || t.accessExpiresAt < new Date() || t.apiKey.revokedAt) return null;
  const k = t.apiKey;
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return apiKeyActor({ id: k.id, name: k.name, role: k.role, scopes: k.scopes.length ? k.scopes : ALL_SCOPES });
}
