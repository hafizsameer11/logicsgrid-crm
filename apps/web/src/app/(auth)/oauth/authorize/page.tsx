import { redirect } from "next/navigation";
import { OAuthError, validateAuthorizeRequest } from "@crm/core";
import { Button } from "@/components/ui";
import { currentUser } from "@/lib/session";
import { decide } from "./actions";

export const dynamic = "force-dynamic";

const KEYS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope"] as const;

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const here = `/oauth/authorize?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => typeof e[1] === "string")).toString()}`;
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);

  let clientName = "";
  let problem = "";
  try {
    const v = await validateAuthorizeRequest(q);
    clientName = v.client.name;
    if (v.error) problem = v.description ?? "The sign-in request is incomplete. Try connecting again from Claude.";
  } catch (e) {
    problem = e instanceof OAuthError ? e.description : "This sign-in request isn't valid. Try connecting again from Claude.";
  }
  if (!problem && user.role !== "admin") problem = "Only an admin can connect Claude to the CRM.";

  if (problem) {
    return (
      <div className="space-y-2">
        <h1 className="text-[17px] font-semibold">Can't connect</h1>
        <p className="text-[13px] text-zinc-600">{problem}</p>
      </div>
    );
  }

  const host = new URL(q.redirect_uri!).host;
  return (
    <form action={decide} className="space-y-4">
      {KEYS.map((k) => (q[k] ? <input key={k} type="hidden" name={k} value={q[k]} /> : null))}
      <div>
        <h1 className="text-[17px] font-semibold">Connect {clientName}?</h1>
        <p className="mt-1 text-[12.5px] text-zinc-500">Signed in as {user.email}</p>
      </div>
      <ul className="list-disc space-y-1 pl-4 text-[13px] text-zinc-700">
        <li>It can search, add and edit leads, notes and tasks, and write email drafts.</li>
        <li>It can't send or approve email, enroll contacts or delete anything. Those come to you for approval.</li>
        <li>Everything it does is logged as Claude. You can disconnect it any time in Settings → API keys.</li>
      </ul>
      <p className="text-[12px] text-zinc-500">You'll be sent back to {host}.</p>
      <div className="flex gap-2">
        <Button name="decision" value="allow" className="flex-1">Allow</Button>
        <Button name="decision" value="deny" variant="secondary" className="flex-1">Cancel</Button>
      </div>
    </form>
  );
}
