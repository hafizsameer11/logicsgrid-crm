import Link from "next/link";
import { listSequences } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Badge, Button, Card, Empty, PageHeader, Table } from "@/components/ui";
import { fmtDate } from "@/lib/format";

export default async function SequencesPage() {
  const { actor } = await requirePageActor();
  const rows = await listSequences(actor);
  return (
    <>
      <PageHeader
        title="Sequences"
        description="Multi-step outreach. Each step is drafted for approval before it goes out, and a sequence stops for a contact when they reply, bounce or unsubscribe."
        actions={<Link href="/sequences/new"><Button>New sequence</Button></Link>}
      />
      <Card>
        {rows.length === 0 ? <Empty>No sequences yet. A sequence is an opener plus follow-ups a few days apart.</Empty> : (
          <Table>
            <thead><tr><th>Name</th><th>Status</th><th>Steps</th><th className="text-right">Active</th><th className="text-right">Replied</th><th className="text-right">Finished</th><th className="text-right">Stopped</th><th>Created</th></tr></thead>
            <tbody>
              {rows.map((s) => {
                const st = s.stats as Record<string, number>;
                return (
                  <tr key={s.id}>
                    <td><Link href={`/sequences/${s.id}`} className="font-medium hover:underline">{s.name}</Link>{s.description ? <div className="max-w-md truncate text-[12px] text-zinc-500">{s.description}</div> : null}</td>
                    <td><Badge tone={s.status === "active" ? "green" : "amber"} dot>{s.status === "active" ? "Active" : "Paused"}</Badge></td>
                    <td className="text-[12.5px] text-zinc-600">{s.steps.length} · day {s.steps.reduce<number[]>((acc, x) => [...acc, (acc.at(-1) ?? 0) + x.delayDays], []).join(", ")}</td>
                    <td className="text-right font-mono">{st.active ?? 0}</td>
                    <td className="text-right font-mono">{st.replied ?? 0}</td>
                    <td className="text-right font-mono">{st.completed ?? 0}</td>
                    <td className="text-right font-mono">{(st.stopped ?? 0) + (st.bounced ?? 0) + (st.unsubscribed ?? 0)}</td>
                    <td className="font-mono text-[12px] text-zinc-500">{fmtDate(s.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
