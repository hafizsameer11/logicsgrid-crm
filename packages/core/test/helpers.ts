import { prisma } from "../src/db";
import { userActor, apiKeyActor, type Actor } from "../src/actor";
import { updateSettings } from "../src/services/settings";
import bcrypt from "bcryptjs";

export async function reset() {
  const tables = ["email_versions", "email_drafts", "messages", "approvals", "activity_log", "notes", "tasks", "deals", "contacts", "companies", "template_versions", "templates", "mailboxes", "api_keys", "sessions", "users", "settings", "enrollments", "sequence_steps", "sequences", "oauth_tokens", "oauth_codes", "oauth_clients", "saved_views"];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} CASCADE`);
}

export async function makeUsers() {
  const hash = await bcrypt.hash("password-123456", 4);
  const admin = await prisma.user.create({ data: { email: "admin@test.dev", name: "Admin", role: "admin", passwordHash: hash } });
  const member = await prisma.user.create({ data: { email: "member@test.dev", name: "Member", role: "member", passwordHash: hash } });
  const adminA: Actor = userActor(admin);
  const memberA: Actor = userActor(member);
  const claudeA: Actor = apiKeyActor({ id: "key_test", name: "test", role: "claude", scopes: ["read", "write"] });
  await updateSettings(adminA, { businessName: "LogicsGrid", businessAddress: "1 Test St, London", publicBaseUrl: "https://crm.test" });
  return { admin, member, adminA, memberA, claudeA };
}
