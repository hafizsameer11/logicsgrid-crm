import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { actorForUser, sessionUser, type Actor } from "@crm/core";

export const SESSION_COOKIE = "lgc_session";

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && !process.env.ALLOW_INSECURE_COOKIES,
    path: "/",
    maxAge: 14 * 86400,
  };
}

export async function currentUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const s = await sessionUser(token);
  return s?.user ?? null;
}

/** For server components: the signed-in user or a redirect to /login. */
export async function requireUser() {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}

export async function requirePageActor(): Promise<{ user: NonNullable<Awaited<ReturnType<typeof currentUser>>>; actor: Actor }> {
  const user = await requireUser();
  return { user, actor: actorForUser(user) };
}

export async function requireAdminPage() {
  const ctx = await requirePageActor();
  if (ctx.user.role !== "admin") redirect("/");
  return ctx;
}
