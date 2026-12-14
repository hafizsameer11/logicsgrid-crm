import { redirect } from "next/navigation";
import { leadFacets, leadStageCounts, leadsToday, listLeads, listMailboxes, listSavedViews, listTemplates } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { Workspace } from "./workspace";

type SP = Record<string, string | undefined>;
const KEYS = ["category", "stage", "country", "size", "fitMin", "emailStatus", "source", "tags", "hasLinkedin", "q", "sort", "dir"] as const;

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { actor, user } = await requirePageActor();
  const params: Record<string, string> = {};
  for (const k of KEYS) if (sp[k]) params[k] = sp[k]!;
  const offset = Number(sp.offset ?? 0) || 0;
  let loaded;
  try {
    loaded = await Promise.all([
      listLeads(actor, { ...params, limit: 50, offset }),
      leadStageCounts(actor, params),
      leadsToday(actor),
      listSavedViews(actor),
      leadFacets(actor),
      listTemplates(actor, "email"),
      listMailboxes(actor),
    ]);
  } catch {
    // a hand-edited URL with a filter we don't know: start again rather than show an error page
    redirect("/leads");
  }
  const [data, counts, today, views, facets, templates, mailboxes] = loaded;
  return (
    <>
      <PageHeader title="Leads" description="Who to email next, by category, and where each lead is in the outreach. Stages update from emails, replies and follow-ups." />
      <Workspace
        data={JSON.parse(JSON.stringify(data))}
        categories={counts.categories}
        today={today}
        views={JSON.parse(JSON.stringify(views))}
        facets={facets}
        templates={templates.map((t) => ({ id: t.id, name: t.name }))}
        mailboxes={mailboxes.filter((m) => m.active).map((m) => ({ id: m.id, address: m.address }))}
        params={params}
        offset={offset}
        isAdmin={user.role === "admin"}
      />
    </>
  );
}
