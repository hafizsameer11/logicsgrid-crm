"use server";
import { redirect } from "next/navigation";
import { actorForUser, createAuthorizationCode, validateAuthorizeRequest } from "@crm/core";
import { currentUser } from "@/lib/session";

/** Allow or deny Claude's sign-in request, then send the browser back to Claude. */
export async function decide(formData: FormData) {
  const q = Object.fromEntries(["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope"].map((k) => [k, (formData.get(k) as string | null) ?? undefined]));
  const user = await currentUser();
  if (!user) redirect("/login");
  const v = await validateAuthorizeRequest(q);
  const back = new URL(q.redirect_uri!);
  if (q.state) back.searchParams.set("state", q.state);
  if (v.error || formData.get("decision") !== "allow" || user.role !== "admin") {
    back.searchParams.set("error", v.error ?? "access_denied");
    redirect(back.toString());
  }
  const code = await createAuthorizationCode(actorForUser(user), {
    client_id: q.client_id!,
    redirect_uri: q.redirect_uri!,
    code_challenge: q.code_challenge!,
    scope: q.scope ?? null,
  });
  back.searchParams.set("code", code);
  redirect(back.toString());
}
