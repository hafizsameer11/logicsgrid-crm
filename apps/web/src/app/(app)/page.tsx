import Link from "next/link";
import { getStats, listActivity, listInbox, listTasks, mailboxStats, outreachStats } from "@crm/core";
import { STAGE_LABEL, fmtDate } from "@/lib/format";
import { requirePageActor } from "@/lib/session";
import { Card, CardHeader, Empty, PageHeader, Table } from "@/components/ui";
import { ClassificationBadge, Timeline } from "@/components/shared";

function pct(n: number | null) {
  return n === null ? "–" : `${(n * 100).toFixed(1)}%`;
}

export default async function Overview() {
  const { actor } = await requirePageActor();
  const [stats, out, boxes, tasks, activity, inbox] = await Promise.all([
    getStats(actor),
    outreachStats(actor),
    mailboxStats(actor),
    listTasks(actor, { done: false, dueBefore: new Date(Date.now() + 7 * 86400_000) }),
    listActivity(actor, { limit: 12 }),
    listInbox(actor, { limit: 6 }),
  ]);
  const max = Math.max(1, ...stats.pipeline.map((p) => p.deals));
  const metrics = [
    { label: "Sent, 24h", value: out.sent24, href: "/schedule" },
    { label: "Sent, 7 days", value: out.sent7, href: "/emails?status=sent" },
    { label: "Replies, 7 days", value: out.replies7, sub: `${pct(out.replyRate7)} reply rate`, href: "/inbox" },
    { label: "Queued", value: out.scheduled, sub: out.failed ? `${out.failed} failed` : undefined, warn: out.failed > 0, href: "/schedule" },
    { label: "Awaiting approval", value: stats.pendingApprovals, href: "/approvals" },
    { label: "Open tasks", value: stats.tasks.open, sub: stats.tasks.overdue ? `${stats.tasks.overdue} overdue` : undefined, warn: stats.tasks.overdue > 0, href: "/tasks" },
  ];
  return (
    <>
      <PageHeader
        title="Overview"
        description={new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
      />
      <div className="mb-4 grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border bg-surface lg:grid-cols-6">
        {metrics.map((m) => (
          <Link key={m.label} href={m.href} className="px-3.5 py-3 hover:bg-zinc-50">
            <div className="text-[12px] text-zinc-500">{m.label}</div>
            <div className="mt-0.5 font-mono text-[22px] leading-8 text-zinc-900 tabular-nums">{m.value}</div>
            <div className={m.warn ? "text-[12px] text-destructive" : "text-[12px] text-zinc-400"}>{m.sub ?? " "}</div>
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader title="Mailboxes today" action={<Link href="/settings#mailboxes" className="text-[12px] text-zinc-500 hover:text-zinc-900">Manage</Link>} />
            {boxes.length === 0 ? <Empty>No mailboxes yet. Add one in Settings to start sending.</Empty> : (
              <Table>
                <thead><tr><th>Mailbox</th><th>Status</th><th className="w-[40%]">Used today</th><th className="text-right">Cap</th></tr></thead>
                <tbody>
                  {boxes.map((b) => (
                    <tr key={b.id}>
                      <td className="font-mono text-[12.5px]">{b.address}</td>
                      <td className="text-[12.5px]">{b.paused ? <span className="text-[#8a4b0b]">Paused</span> : b.health === "error" ? <span className="text-destructive">Error</span> : b.health === "ok" ? <span className="text-primary">Healthy</span> : <span className="text-zinc-500">Not tested</span>}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 rounded-full bg-zinc-100"><div className="h-1.5 rounded-full bg-zinc-700" style={{ width: `${Math.min(100, (b.used / Math.max(1, b.cap)) * 100)}%` }} /></div>
                          <span className="w-8 text-right font-mono text-[12px] text-zinc-600">{b.used}</span>
                        </div>
                      </td>
                      <td className="text-right font-mono text-[12.5px]">{b.cap}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader title="Pipeline" action={<Link href="/pipeline" className="text-[12px] text-zinc-500 hover:text-zinc-900">Board</Link>} />
              <div className="space-y-1.5 px-3.5 py-3">
                {stats.pipeline.map((p) => (
                  <div key={p.stage} className="flex items-center gap-3 text-[12.5px]">
                    <div className="w-20 text-zinc-600">{STAGE_LABEL[p.stage]}</div>
                    <div className="h-1.5 flex-1 rounded-full bg-zinc-100"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(p.deals / max) * 100}%` }} /></div>
                    <div className="w-6 text-right font-mono text-zinc-700">{p.deals}</div>
                  </div>
                ))}
              </div>
            </Card>
            <Card>
              <CardHeader title="By segment, 30 days" />
              {out.segments.length === 0 ? <Empty>Nothing sent yet.</Empty> : (
                <Table>
                  <thead><tr><th>Segment</th><th className="text-right">Sent</th><th className="text-right">Replies</th><th className="text-right">Rate</th></tr></thead>
                  <tbody>
                    {out.segments.slice(0, 6).map((s) => (
                      <tr key={s.segment}><td>{s.segment}</td><td className="text-right font-mono">{s.sent}</td><td className="text-right font-mono">{s.replies}</td><td className="text-right font-mono">{pct(s.sent ? s.replies / s.sent : null)}</td></tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          </div>
          <Timeline items={activity.items} title="Recent activity" />
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Latest replies" action={<Link href="/inbox" className="text-[12px] text-zinc-500 hover:text-zinc-900">Inbox</Link>} />
            {inbox.messages.length === 0 ? <Empty>No replies yet.</Empty> : null}
            <ul className="divide-y divide-zinc-100">
              {inbox.messages.map((m) => (
                <li key={m.id}>
                  <Link href={`/inbox/${m.id}`} className="block px-3.5 py-2 hover:bg-zinc-50">
                    <div className="flex items-center justify-between gap-2">
                      <span className={m.read ? "truncate text-zinc-700" : "truncate font-medium text-zinc-900"}>{m.contact?.name ?? m.from}</span>
                      <ClassificationBadge value={m.classification} />
                    </div>
                    <div className="truncate text-[12px] text-zinc-500">{m.snippet || m.subject}</div>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <CardHeader title="Due this week" action={<Link href="/tasks" className="text-[12px] text-zinc-500 hover:text-zinc-900">Tasks</Link>} />
            {tasks.length === 0 ? <Empty>Nothing due.</Empty> : null}
            <ul className="divide-y divide-zinc-100">
              {tasks.slice(0, 8).map((t) => (
                <li key={t.id} className="px-3.5 py-2">
                  <div className="text-zinc-800">{t.text}</div>
                  <div className="text-[12px] text-zinc-500">{fmtDate(t.dueAt)} {t.company?.name ?? t.deal?.title ?? ""}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
