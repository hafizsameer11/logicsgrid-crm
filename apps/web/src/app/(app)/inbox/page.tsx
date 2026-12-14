import Link from "next/link";
import { CLASSIFICATIONS, listInbox } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, Empty, PageHeader } from "@/components/ui";
import { ClassificationBadge } from "@/components/shared";
import { CLASS_LABEL, fmtDate, cn } from "@/lib/format";
import { SyncButton } from "./sync";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string; unread?: string }> }) {
  const sp = await searchParams;
  const { actor } = await requirePageActor();
  const c = (CLASSIFICATIONS as readonly string[]).includes(sp.c ?? "") ? sp.c : undefined;
  const data = await listInbox(actor, { classification: c, unread: sp.unread === "1" ? true : undefined, limit: 100 });
  const total = Object.values(data.counts).reduce((a: number, b) => a + (b as number), 0);
  const tabs: { key?: string; label: string; n: number; unread?: boolean }[] = [
    { label: "All", n: total },
    { label: "Unread", n: data.unread, unread: true },
    ...["interested", "not_now", "other", "not_interested", "out_of_office", "unsubscribe", "bounce"].map((k) => ({ key: k, label: CLASS_LABEL[k]!, n: (data.counts[k] as number) ?? 0 })),
  ];
  return (
    <>
      <PageHeader title="Inbox" description="Replies and bounces from your leads, pulled from each mailbox over IMAP. Mail from anyone else is left alone." actions={<SyncButton />} />
      <div className="mb-3 flex flex-wrap gap-1 border-b border-border">
        {tabs.map((t) => {
          const href = t.unread ? "/inbox?unread=1" : t.key ? `/inbox?c=${t.key}` : "/inbox";
          const active = t.unread ? sp.unread === "1" : t.key ? c === t.key : !c && sp.unread !== "1";
          return (
            <Link key={t.label} href={href} className={cn("-mb-px border-b-2 px-2.5 pb-2 pt-1 text-[12.5px]", active ? "border-ink font-medium text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800")}>
              {t.label} <span className="font-mono text-[11.5px] text-zinc-400">{t.n}</span>
            </Link>
          );
        })}
      </div>
      <Card>
        {data.messages.length === 0 ? <Empty>No replies here yet. The worker checks every mailbox every 5 minutes, or press Sync now.</Empty> : (
          <ul className="divide-y divide-zinc-100">
            {data.messages.map((m) => (
              <li key={m.id}>
                <Link href={`/inbox/${m.id}`} className="grid grid-cols-[8px_200px_1fr_auto_auto] items-center gap-3 px-3.5 py-2 hover:bg-zinc-50">
                  <span className={cn("h-1.5 w-1.5 rounded-full", m.read ? "bg-transparent" : "bg-primary")} />
                  <span className="min-w-0">
                    <span className={cn("block truncate", m.read ? "text-zinc-700" : "font-medium text-zinc-900")}>{m.contact?.name ?? m.from}</span>
                    <span className="block truncate text-[12px] text-zinc-500">{m.contact?.company ?? (m.company ? <>{m.company.name} <span className="text-[#8a4b0b]">· not a contact yet</span></> : m.from)}</span>
                  </span>
                  <span className="min-w-0 truncate text-[12.5px]">
                    <span className={m.read ? "text-zinc-700" : "font-medium text-zinc-900"}>{m.subject}</span>
                    <span className="text-zinc-500"> — {m.snippet}</span>
                  </span>
                  <ClassificationBadge value={m.classification} />
                  <span className="w-28 text-right font-mono text-[11.5px] text-zinc-500">{fmtDate(m.receivedAt, true)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
