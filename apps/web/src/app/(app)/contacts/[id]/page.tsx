import { contactName, EMAIL_SOURCE_LABEL, fmtDate } from "@/lib/format";
import Link from "next/link";
import { getContact, timeline } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Badge, Button, Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { DraftStatusBadge, EmailStatusBadge, NotesPanel, StageBadge, TasksPanel, Timeline } from "@/components/shared";
import { ContactActions } from "./client";


export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, user } = await requirePageActor();
  const [c, tl] = await Promise.all([getContact(actor, id), timeline(actor, { contactId: id })]);
  const deal = c.company?.deals[0];
  return (
    <>
      <PageHeader
        title={contactName(c)}
        description={
          <>
            {c.title ? `${c.title} at ` : ""}
            {c.company ? <Link className="hover:underline" href={`/companies/${c.company.id}`}>{c.company.name}</Link> : "no company"}
          </>
        }
        actions={
          <>
            <Link href={`/emails/new?contactId=${c.id}`}><Button disabled={c.unsubscribed || c.emailStatus === "bounced" || c.emailStatus === "invalid" || !c.email}>Write email</Button></Link>
            <ContactActions contact={JSON.parse(JSON.stringify(c))} isAdmin={user.role === "admin"} />
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-sm md:grid-cols-3">
              <div>
                <div className="text-xs text-muted-foreground">Email</div>
                {c.email ?? "–"} <EmailStatusBadge status={c.emailStatus} />
                <div className="text-xs text-muted-foreground">
                  {[c.emailSource ? `From ${EMAIL_SOURCE_LABEL[c.emailSource] ?? c.emailSource}` : null, c.emailCheckedAt ? `checked ${fmtDate(c.emailCheckedAt)}${c.emailCheckNote ? ` (${c.emailCheckNote})` : ""}` : null].filter(Boolean).join(" · ")}
                </div>
              </div>
              <div><div className="text-xs text-muted-foreground">Role</div>{[c.isDecisionMaker ? "Decision-maker" : null, c.isPrimary ? "Primary contact" : null].filter(Boolean).join(" · ") || "–"}</div>
              <div><div className="text-xs text-muted-foreground">Phone</div>{c.phone ?? "–"}</div>
              <div><div className="text-xs text-muted-foreground">Subscription</div>{c.unsubscribed ? <Badge tone="red">unsubscribed</Badge> : <Badge tone="green">subscribed</Badge>}</div>
              <div><div className="text-xs text-muted-foreground">Deal stage</div>{deal ? <StageBadge stage={deal.stage} /> : "–"}</div>
              <div><div className="text-xs text-muted-foreground">LinkedIn</div>{c.linkedinUrl ? <a className="text-primary hover:underline" href={c.linkedinUrl} target="_blank" rel="noreferrer">profile</a> : "–"} {c.linkedinStatus ? <Badge>{c.linkedinStatus}</Badge> : null}</div>
              <div><div className="text-xs text-muted-foreground">City / timezone</div>{[c.city, c.timezone].filter(Boolean).join(" · ") || "–"}</div>
              <div><div className="text-xs text-muted-foreground">Custom line</div>{c.customLine ?? "–"}</div>
            </div>
          </Card>
          <Card>
            <CardHeader title="Emails" />
            {c.emails.length === 0 ? <Empty>No emails yet.</Empty> : (
              <ul className="divide-y divide-border">
                {c.emails.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <Link className="flex-1 font-medium hover:underline" href={`/emails/${e.id}`}>{e.subject || "(no subject)"}</Link>
                    <span className="text-xs text-muted-foreground">{e.authorName} · {fmtDate(e.updatedAt)}</span>
                    <DraftStatusBadge status={e.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Timeline items={tl} />
        </div>
        <div className="space-y-5">
          <TasksPanel target={{ contactId: c.id }} tasks={c.tasks} />
          <NotesPanel target={{ contactId: c.id }} notes={c.notes} />
        </div>
      </div>
    </>
  );
}
