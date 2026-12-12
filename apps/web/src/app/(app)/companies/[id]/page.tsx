import { contactName, EMAIL_SOURCE_LABEL, fmtDate, OUTSOURCING_LABEL, PLATFORM_LABEL, RESEARCH_LABEL } from "@/lib/format";
import Link from "next/link";
import { getCompany, timeline } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Badge, Card, CardHeader, Empty, PageHeader, Table } from "@/components/ui";
import { EmailStatusBadge, NotesPanel, TasksPanel, Timeline } from "@/components/shared";
import { CompanyActions, AddContactButton, DealsPanel } from "./client";

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, user } = await requirePageActor();
  const [c, tl] = await Promise.all([getCompany(actor, id), timeline(actor, { companyId: id })]);
  return (
    <>
      <PageHeader
        title={c.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {c.domain ? <a href={`https://${c.domain}`} target="_blank" rel="noreferrer" className="hover:underline">{c.domain}</a> : <span>No website</span>}
            {c.isCompetitor ? <Badge tone="red">Competitor</Badge> : null}
          </span>
        }
        actions={<CompanyActions company={JSON.parse(JSON.stringify(c))} isAdmin={user.role === "admin"} />}
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-sm md:grid-cols-4">
              {[
                ["Segment", c.segment], ["Country", c.country], ["City", c.city], ["Size band", c.size],
                ["Team size", c.teamSize], ["Fit score", c.fitScore], ["Source", c.source], ["Tags", c.tags.join(", ")],
                ["Shared inbox", c.sharedEmail], ["Phone", c.phone], ["Site platform", c.platform ? PLATFORM_LABEL[c.platform] ?? c.platform : null],
                ["Outsourcing", OUTSOURCING_LABEL[c.outsourcingSignal] ?? c.outsourcingSignal],
                ["Research", `${RESEARCH_LABEL[c.researchStatus] ?? c.researchStatus}${c.researchedAt ? ` · ${fmtDate(c.researchedAt)}` : ""}`],
              ].map(([k, v]) => (
                <div key={String(k)}>
                  <div className="text-xs text-muted-foreground">{k}</div>
                  <div>{v === null || v === undefined || v === "" ? "–" : String(v)}</div>
                </div>
              ))}
              <div>
                <div className="text-xs text-muted-foreground">LinkedIn</div>
                <div>{c.linkedinUrl ? <a className="text-primary hover:underline" href={c.linkedinUrl} target="_blank" rel="noreferrer">company page</a> : "–"}</div>
              </div>
            </div>
            {c.customFields && typeof c.customFields === "object" && Object.keys(c.customFields).length ? (
              <div className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-border p-4 text-sm md:grid-cols-4">
                {Object.entries(c.customFields as Record<string, unknown>).map(([k, v]) => (
                  <div key={k}>
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className="break-words">{v === null || v === "" ? "–" : String(v)}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </Card>
          <Card>
            <CardHeader title="Contacts" action={<AddContactButton companyId={c.id} />} />
            {c.contacts.length === 0 ? <Empty>No contacts yet.</Empty> : (
              <Table>
                <thead><tr><th>Name</th><th>Title</th><th>Email</th><th>Status</th><th>Source</th><th>LinkedIn</th></tr></thead>
                <tbody>
                  {c.contacts.map((p) => (
                    <tr key={p.id}>
                      <td><Link className="font-medium hover:underline" href={`/contacts/${p.id}`}>{contactName(p)}</Link>{p.isPrimary ? <Badge className="ml-1.5" tone="blue">Primary</Badge> : null}{p.isDecisionMaker ? <Badge className="ml-1.5" tone="purple">Decision-maker</Badge> : null}{p.unsubscribed ? <span className="ml-1 text-xs text-red-600">unsubscribed</span> : null}</td>
                      <td>{p.title}</td>
                      <td>{p.email}</td>
                      <td><EmailStatusBadge status={p.emailStatus} /></td>
                      <td>{p.emailSource ? EMAIL_SOURCE_LABEL[p.emailSource] ?? p.emailSource : ""}</td>
                      <td>{p.linkedinUrl ? <a className="text-primary hover:underline" href={p.linkedinUrl} target="_blank" rel="noreferrer">profile</a> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          <DealsPanel companyId={c.id} deals={JSON.parse(JSON.stringify(c.deals))} />
          <Timeline items={tl} />
        </div>
        <div className="space-y-5">
          <TasksPanel target={{ companyId: c.id }} tasks={c.tasks} />
          <NotesPanel target={{ companyId: c.id }} notes={c.notes} />
        </div>
      </div>
    </>
  );
}
