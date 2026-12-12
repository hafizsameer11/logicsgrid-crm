import { cn, describeLog, fmtDate } from "@/lib/format";
import Link from "next/link";
import { listActivity } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, Empty, PageHeader, Table } from "@/components/ui";
import { ActorIcon } from "@/components/shared";

import { LogDetail } from "./detail";

const ENTITY_LINK: Record<string, string> = { company: "/companies/", contact: "/contacts/", email: "/emails/" };

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ actor?: string; entity?: string; cursor?: string }> }) {
  const sp = await searchParams;
  const { actor } = await requirePageActor();
  const data = await listActivity(actor, { actor: sp.actor === "user" || sp.actor === "claude" ? sp.actor : undefined, entity: sp.entity || undefined, cursor: sp.cursor, limit: 100 });
  const tab = (a?: string) => cn("rounded-md px-3 py-1.5 text-sm", (sp.actor ?? "") === (a ?? "") ? "bg-white shadow-sm font-medium" : "text-muted-foreground");
  return (
    <>
      <PageHeader title="Activity log" description="Every write, by you, your team or Claude." />
      <div className="mb-4 inline-flex gap-1 rounded-lg bg-zinc-100 p-1">
        <Link className={tab()} href="/activity">Everyone</Link>
        <Link className={tab("user")} href="/activity?actor=user">People</Link>
        <Link className={tab("claude")} href="/activity?actor=claude">Claude</Link>
      </div>
      <Card>
        {data.items.length === 0 ? <Empty>No activity.</Empty> : (
          <Table>
            <thead><tr><th className="w-44">When</th><th>Who</th><th>What</th><th>Record</th><th></th></tr></thead>
            <tbody>
              {data.items.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap text-xs text-muted-foreground">{fmtDate(l.createdAt, true)}</td>
                  <td><span className="inline-flex items-center gap-1.5"><ActorIcon actor={l.actor} />{l.actorName}</span></td>
                  <td>{describeLog(l)}</td>
                  <td className="text-xs">
                    {l.entityId && ENTITY_LINK[l.entity] ? <Link className="text-primary hover:underline" href={ENTITY_LINK[l.entity] + l.entityId}>{l.entity}</Link> : l.entity}
                  </td>
                  <td><LogDetail before={l.before} after={l.after} /></td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data.nextCursor ? (
          <div className="px-4 py-2 text-xs">
            <Link className="text-primary hover:underline" href={`/activity?${new URLSearchParams({ ...(sp.actor ? { actor: sp.actor } : {}), cursor: data.nextCursor })}`}>Older</Link>
          </div>
        ) : null}
      </Card>
    </>
  );
}
