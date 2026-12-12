import { actorFromAccessToken } from "./oauth";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Role } from "@prisma/client";
import { prisma } from "../db";
import { type Actor, apiKeyActor, requireAdmin, userActor, ALL_SCOPES } from "../actor";
import { AppError, notFound } from "../errors";
import { logActivity } from "../activity";
import { decrypt, encrypt, generateTotpSecret, randomToken, sha256, totpUri, verifyTotp } from "../crypto";

const SESSION_DAYS = 14;
const password = z.string().min(10, "Password must be at least 10 characters").max(200);

/* ---------------- users ---------------- */

export async function userCount() {
  return prisma.user.count();
}

export const newUserInput = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(1).max(100),
  password,
  role: z.enum(["admin", "member"]).default("member"),
});

/** Creates the first admin. Fails once any user exists. */
export async function setupFirstAdmin(input: unknown) {
  const data = newUserInput.parse({ ...(input as object), role: "admin" });
  if ((await prisma.user.count()) > 0) throw new AppError("forbidden", "Setup is already complete");
  return prisma.user.create({
    data: { email: data.email, name: data.name, role: "admin", passwordHash: await bcrypt.hash(data.password, 12) },
  });
}

export async function createUser(actor: Actor, input: unknown) {
  requireAdmin(actor, "add users");
  const data = newUserInput.parse(input);
  if (await prisma.user.findUnique({ where: { email: data.email } })) throw new AppError("conflict", "A user with that email exists");
  return prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { email: data.email, name: data.name, role: data.role as Role, passwordHash: await bcrypt.hash(data.password, 12) },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });
    await logActivity(tx, actor, "create", "user", u.id, null, u);
    return u;
  });
}

export async function listUsers(actor: Actor) {
  requireAdmin(actor, "list users");
  return prisma.user.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, role: true, totpEnabled: true, disabledAt: true, createdAt: true },
  });
}

export async function setUserDisabled(actor: Actor, id: string, disabled: boolean) {
  requireAdmin(actor, "disable users");
  if (actor.id === id) throw new AppError("bad_request", "You cannot disable yourself");
  return prisma.$transaction(async (tx) => {
    const u = await tx.user.update({ where: { id }, data: { disabledAt: disabled ? new Date() : null } });
    if (disabled) await tx.session.deleteMany({ where: { userId: id } });
    await logActivity(tx, actor, disabled ? "disable" : "enable", "user", id);
    return u;
  });
}

export async function changePassword(userId: string, current: string, next: string) {
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u || !(await bcrypt.compare(current, u.passwordHash))) throw new AppError("unauthorized", "Current password is wrong");
  password.parse(next);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(next, 12) } });
}

/* ---------------- sessions ---------------- */

/** Step 1 of login. Returns a session token; if 2FA is on the session is unverified until verifyLoginTotp. */
export async function login(email: string, pw: string, meta: { userAgent?: string; ip?: string } = {}) {
  const u = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  // constant-ish time: always run a compare
  const ok = await bcrypt.compare(pw, u?.passwordHash ?? "$2a$12$CwTycUXWue0Thq9StjUM0uJ8.ZpHvPpZ7Z1j6m5wX1o4e9F2b6l1e");
  if (!u || !ok || u.disabledAt) throw new AppError("unauthorized", "Wrong email or password");
  const token = randomToken();
  await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      userId: u.id,
      verified: !u.totpEnabled,
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000),
      userAgent: meta.userAgent?.slice(0, 300),
      ip: meta.ip,
    },
  });
  return { token, needsTotp: u.totpEnabled };
}

export async function verifyLoginTotp(token: string, code: string) {
  const s = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!s || s.expiresAt < new Date()) throw new AppError("unauthorized", "Session expired, sign in again");
  if (!s.user.totpSecretEnc) throw new AppError("bad_request", "2FA is not set up");
  if (!verifyTotp(decrypt(s.user.totpSecretEnc), code)) throw new AppError("unauthorized", "Wrong code");
  await prisma.session.update({ where: { id: s.id }, data: { verified: true } });
}

export async function sessionUser(token: string | undefined | null, opts: { allowUnverified?: boolean } = {}) {
  if (!token) return null;
  const s = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!s || s.expiresAt < new Date() || s.user.disabledAt) return null;
  if (!s.verified && !opts.allowUnverified) return null;
  if (Date.now() - s.lastSeenAt.getTime() > 5 * 60_000) {
    await prisma.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
  }
  const { passwordHash: _p, totpSecretEnc: _t, ...user } = s.user;
  return { session: { id: s.id, verified: s.verified }, user };
}

export async function logout(token: string) {
  await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
}

export function actorForUser(u: { id: string; name: string; role: Role }): Actor {
  return userActor({ id: u.id, name: u.name, role: u.role });
}

/* ---------------- 2FA ---------------- */

export async function beginTotpSetup(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u) notFound("User");
  if (u.totpEnabled) throw new AppError("conflict", "2FA is already on");
  const secret = generateTotpSecret();
  await prisma.user.update({ where: { id: userId }, data: { totpSecretEnc: encrypt(secret) } });
  return { secret, uri: totpUri(secret, u.email) };
}

export async function confirmTotpSetup(userId: string, code: string) {
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u?.totpSecretEnc) throw new AppError("bad_request", "Start 2FA setup first");
  if (!verifyTotp(decrypt(u.totpSecretEnc), code)) throw new AppError("bad_request", "That code is not right. Check your phone's clock and try again.");
  await prisma.user.update({ where: { id: userId }, data: { totpEnabled: true } });
}

export async function disableTotp(userId: string, code: string) {
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u?.totpEnabled || !u.totpSecretEnc) throw new AppError("bad_request", "2FA is not on");
  if (!verifyTotp(decrypt(u.totpSecretEnc), code)) throw new AppError("bad_request", "Wrong code");
  await prisma.user.update({ where: { id: userId }, data: { totpEnabled: false, totpSecretEnc: null } });
}

/* ---------------- API keys ---------------- */

export const apiKeyInput = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(["read", "write", "send"])).min(1),
  role: z.enum(["claude", "member"]).default("claude"),
});

/** Returns the plaintext key once; only its hash is stored. */
export async function createApiKey(actor: Actor, input: unknown) {
  requireAdmin(actor, "create API keys");
  const data = apiKeyInput.parse(input);
  const prefix = `lgc_${randomToken(6)}`;
  const secret = randomToken(24);
  const key = `${prefix}.${secret}`;
  const row = await prisma.$transaction(async (tx) => {
    const k = await tx.apiKey.create({
      data: { name: data.name, prefix, keyHash: sha256(key), scopes: data.scopes, role: data.role as Role, createdById: actor.id! },
    });
    await logActivity(tx, actor, "create", "api_key", k.id, null, { name: k.name, scopes: k.scopes, role: k.role });
    return k;
  });
  return { id: row.id, name: row.name, prefix, scopes: row.scopes, role: row.role, key };
}

export async function listApiKeys(actor: Actor) {
  requireAdmin(actor, "list API keys");
  return prisma.apiKey.findMany({
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, prefix: true, scopes: true, role: true, lastUsedAt: true, revokedAt: true, createdAt: true },
  });
}

export async function revokeApiKey(actor: Actor, id: string) {
  requireAdmin(actor, "revoke API keys");
  return prisma.$transaction(async (tx) => {
    await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await logActivity(tx, actor, "revoke", "api_key", id);
  });
}

/** Resolve "Bearer lgc_xxx.yyy" to an Actor, or null. */
export async function actorFromApiKey(key: string | null | undefined): Promise<Actor | null> {
  if (!key) return null;
  if (key.trim().startsWith("lgo_")) return actorFromAccessToken(key.trim());
  const k = await prisma.apiKey.findUnique({ where: { keyHash: sha256(key.trim()) } });
  if (!k || k.revokedAt) return null;
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return apiKeyActor({ id: k.id, name: k.name, role: k.role, scopes: k.scopes.length ? k.scopes : ALL_SCOPES });
}
