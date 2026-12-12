import { cn, contactName, fmtDate } from "@/lib/format";
import Link from "next/link";
import { listDrafts } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Badge, Card, Empty, PageHeader, Table } from "@/components/ui";
import { DraftStatusBadge } from "@/components/shared";


const TABS = [["", "All"], ["draft", "Drafts"], ["rejected", "Returned"], ["pending_approval", "Waiting approval"], ["approved", "Approved"], ["scheduled", "Scheduled"]] as const;

export default async function EmailsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status } = await searchParams;
  const { actor, user } = await requirePageActor();
  const drafts = await listDrafts(actor, { status: (status || undefined) as never });
  return (
    <>
      <PageHeader title="Emails" description={user.role === "admin" ? "Every email written by you, your team and Claude." : "Your drafts. Open a contact to write a new one."} />
      <div className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-zinc-100 p-1">
        {TABS.map(([k, label]) => (
          <Link key={k} href={k ? `/emails?status=${k}` : "/emails"} className={cn("rounded-md px-3 py-1.5 text-sm", (status ?? "") === k ? "bg-white font-medium shadow-sm" : "text-muted-foreground")}>{label}</Link>
        ))}
      </div>
      <Card>
        {drafts.length === 0 ? <Empty>No emails here. Open a contact and click “Write email”.</Empty> : (
          <Table>
            <thead><tr><th>Subject</th><th>To</th><th>Author</th><th>From</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>
              {drafts.map((d) => (
                <tr key={d.id} className="hover:bg-zinc-50">
                  <td><Link className="font-medium hover:underline" href={`/emails/${d.id}`}>{d.subject || "(no subject)"}</Link></td>
                  <td>{contactName(d.contact)}<div className="text-xs text-muted-foreground">{d.contact.company?.name}</div></td>
                  <td>{d.authorType === "claude" ? <Badge tone="purple">{d.authorName}</Badge> : d.authorName}</td>
                  <td className="text-xs">{d.mailbox?.address}</td>
                  <td><DraftStatusBadge status={d.status} /></td>
                  <td className="text-xs text-muted-foreground">{fmtDate(d.updatedAt, true)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
