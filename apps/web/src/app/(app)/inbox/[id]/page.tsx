import Link from "next/link";
import { getThread } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, CardHeader, PageHeader } from "@/components/ui";
import { DraftStatusBadge, ClassificationBadge } from "@/components/shared";
import { fmtDate, cn } from "@/lib/format";
import { LinkContact, ThreadActions } from "./actions";

export default async function ThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requirePageActor();
  const t = await getThread(actor, id);
  const current = t.messages.find((m) => m.id === id) ?? t.messages.at(-1)!;
  const name = t.contact ? [t.contact.firstName, t.contact.lastName].filter(Boolean).join(" ") || t.contact.email : current.from;
  return (
    <>
      <PageHeader title={current.subject || "(no subject)"} description={<Link href="/inbox" className="hover:text-zinc-900">← Inbox</Link>} />
      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="space-y-2">
          {t.messages.map((m) => (
            <Card key={m.id} className={cn(m.direction === "outbound" && "bg-zinc-50/60")}>
              <div className="flex min-h-10 items-center gap-2 border-b border-border px-3.5 text-[12.5px]">
                <span className={cn("font-medium", m.direction === "outbound" ? "text-zinc-600" : "text-zinc-900")}>{m.direction === "outbound" ? `You (${m.mailbox?.address ?? m.from})` : m.from}</span>
                <span className="text-zinc-400">to {m.to}</span>
                {m.direction === "inbound" ? <span className="ml-1"><ClassificationBadge value={m.classification} /></span> : null}
                <span className="ml-auto font-mono text-[11.5px] text-zinc-500">{fmtDate(m.at, true)}</span>
              </div>
              <div className="whitespace-pre-wrap px-3.5 py-3 text-[13px] leading-relaxed text-zinc-800">{m.text?.trim() || "(no text part)"}</div>
            </Card>
          ))}
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader title="Contact" />
            <div className="space-y-1 px-3.5 py-3 text-[12.5px]">
              {t.contact ? (
                <>
                  <Link href={`/contacts/${t.contact.id}`} className="font-medium hover:underline">{name}</Link>
                  <div className="font-mono text-[12px] text-zinc-600">{t.contact.email}</div>
                  {t.contact.company ? <Link href={`/companies/${t.contact.company.id}`} className="block text-zinc-600 hover:underline">{t.contact.company.name}</Link> : null}
                  {t.contact.unsubscribed ? <div className="text-destructive">Unsubscribed</div> : null}
                </>
              ) : t.company ? (
                <LinkContact messageId={current.id} from={current.from} company={t.company} />
              ) : <span className="text-zinc-500">Not matched to a contact.</span>}
            </div>
          </Card>
          <ThreadActions
            messageId={current.id}
            classification={current.direction === "inbound" ? current.classification : null}
            classifiedBy={current.direction === "inbound" ? current.classifiedBy : null}
            contactId={t.contact?.id ?? null}
            canReply={!!t.contact && !t.contact.unsubscribed && current.direction === "inbound"}
          />
          {t.pendingReplies.length ? (
            <Card>
              <CardHeader title="Your replies in progress" />
              <ul className="divide-y divide-zinc-100 text-[12.5px]">
                {t.pendingReplies.map((r) => (
                  <li key={r.id} className="flex items-center gap-2 px-3.5 py-2">
                    <Link href={`/emails/${r.id}`} className="min-w-0 flex-1 truncate hover:underline">{r.subject}</Link>
                    <DraftStatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
