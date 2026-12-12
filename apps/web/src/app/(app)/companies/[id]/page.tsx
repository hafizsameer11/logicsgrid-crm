import { contactName } from "@/lib/format";
import Link from "next/link";
import { getCompany, timeline } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, CardHeader, Empty, PageHeader, Table } from "@/components/ui";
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
        description={<a href={`https://${c.domain}`} target="_blank" rel="noreferrer" className="hover:underline">{c.domain}</a>}
        actions={<CompanyActions company={JSON.parse(JSON.stringify(c))} isAdmin={user.role === "admin"} />}
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-sm md:grid-cols-4">
              {[
                ["Segment", c.segment], ["Country", c.country], ["City", c.city], ["Size", c.size],
                ["Fit score", c.fitScore], ["Status", c.status], ["Source", c.source], ["Tags", c.tags.join(", ")],
              ].map(([k, v]) => (
                <div key={String(k)}>
                  <div className="text-xs text-muted-foreground">{k}</div>
                  <div>{v === null || v === undefined || v === "" ? "–" : String(v)}</div>
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Contacts" action={<AddContactButton companyId={c.id} />} />
            {c.contacts.length === 0 ? <Empty>No contacts yet.</Empty> : (
              <Table>
                <thead><tr><th>Name</th><th>Title</th><th>Email</th><th>Status</th><th>LinkedIn</th></tr></thead>
                <tbody>
                  {c.contacts.map((p) => (
                    <tr key={p.id}>
                      <td><Link className="font-medium hover:underline" href={`/contacts/${p.id}`}>{contactName(p)}</Link>{p.unsubscribed ? <span className="ml-1 text-xs text-red-600">unsubscribed</span> : null}</td>
                      <td>{p.title}</td>
                      <td>{p.email}</td>
                      <td><EmailStatusBadge status={p.emailStatus} /></td>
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
