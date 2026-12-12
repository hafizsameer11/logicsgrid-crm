"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, Empty, ErrorText, Table, cn } from "@/components/ui";
import { DraftStatusBadge } from "@/components/shared";
import { SchedulePicker } from "@/components/schedule-picker";
import { api, errMsg } from "@/lib/client";
import { fmtInZone } from "@/lib/format";

type Email = {
  id: string; subject: string; status: string; scheduleMode: string; at: string | null; dayKey: string | null; recipientTimezone: string; recipientLocal: string | null;
  contactId: string; contactName: string; company: string | null; mailbox: string | null; stepNo: number | null; lastError: string | null; attempts: number;
};
type Data = {
  timezone: string;
  days: string[];
  mailboxes: { mailboxId: string; address: string; paused: boolean; timezone: string; window: string; days: { date: string; used: number; cap: number }[] }[];
  emails: Email[];
};

function dayLabel(key: string, tz: string) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!, 12));
  return dt.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }) + (key === new Date().toLocaleDateString("en-CA", { timeZone: tz }) ? " · today" : "");
}

export function ScheduleView({ data, isAdmin }: { data: Data; isAdmin: boolean }) {
  const router = useRouter();
  const [pick, setPick] = useState<string | null>(null);
  const [error, setError] = useState("");
  const failed = data.emails.filter((e) => e.status === "failed");
  const queued = data.emails.filter((e) => e.status !== "failed");
  const byDay = new Map<string, Email[]>();
  for (const e of queued) if (e.dayKey) byDay.set(e.dayKey, [...(byDay.get(e.dayKey) ?? []), e]);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); router.refresh(); } catch (e) { setError(errMsg(e)); }
  };

  return (
    <div className="space-y-4">
      <ErrorText>{error}</ErrorText>
      <Card>
        <CardHeader title="Capacity" action={<Link href="/settings#mailboxes" className="text-[12px] text-zinc-500 hover:text-zinc-900">Mailbox settings</Link>} />
        {data.mailboxes.length === 0 ? <Empty>No active mailboxes. Add one in Settings.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr>
                  <th className="sticky left-0 h-8 min-w-56 border-b border-border bg-zinc-50 px-3 text-left font-medium text-zinc-500">Mailbox</th>
                  {data.days.map((d) => <th key={d} className="h-8 min-w-16 border-b border-l border-border bg-zinc-50 px-1 text-center font-medium text-zinc-500">{dayLabel(d, data.timezone).replace(" · today", "")}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.mailboxes.map((m) => (
                  <tr key={m.mailboxId}>
                    <td className="sticky left-0 border-b border-zinc-100 bg-white px-3 py-1.5">
                      <div className="font-mono text-[12px]">{m.address}</div>
                      <div className="text-[11.5px] text-zinc-500">{m.paused ? "Paused · " : ""}{m.window} {m.timezone}</div>
                    </td>
                    {m.days.map((d) => {
                      const ratio = d.used / Math.max(1, d.cap);
                      return (
                        <td key={d.date} className={cn("border-b border-l border-zinc-100 px-1 text-center font-mono", ratio >= 1 ? "bg-[#fbf1e4] text-[#8a4b0b]" : d.used ? "bg-primary-soft text-[#185a42]" : "text-zinc-400")}>
                          {d.used}<span className="text-zinc-400">/{d.cap}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {failed.length ? (
        <Card>
          <CardHeader title={`Failed (${failed.length})`} />
          <Table>
            <thead><tr><th>Contact</th><th>Subject</th><th>Error</th><th>Attempts</th><th></th></tr></thead>
            <tbody>
              {failed.map((e) => (
                <tr key={e.id}>
                  <td><Link className="hover:underline" href={`/contacts/${e.contactId}`}>{e.contactName}</Link><div className="text-[12px] text-zinc-500">{e.company}</div></td>
                  <td><Link className="hover:underline" href={`/emails/${e.id}`}>{e.subject}</Link></td>
                  <td className="max-w-80 truncate text-[12.5px] text-destructive" title={e.lastError ?? ""}>{e.lastError}</td>
                  <td className="font-mono">{e.attempts}</td>
                  <td className="whitespace-nowrap text-right">{isAdmin ? <Button size="sm" variant="outline" onClick={() => act(() => api(`/emails/${e.id}/retry`, { method: "POST" }))}>Retry now</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={`Queued and sent today (${queued.length})`} />
        {queued.length === 0 ? <Empty>Nothing scheduled. Approve emails to put them on the schedule.</Empty> : (
          <Table>
            <thead><tr><th className="w-28">Your time</th><th>Recipient time</th><th>Contact</th><th>Subject</th><th>Mailbox</th><th>Status</th><th></th></tr></thead>
            {[...byDay.entries()].map(([day, list]) => (
              <tbody key={day}>
                <tr><td colSpan={7} className="!h-7 bg-zinc-50 !py-0 text-[11.5px] font-medium text-zinc-500">{dayLabel(day, data.timezone)} · {list.length}</td></tr>
                {list.map((e) => (
                  <tr key={e.id}>
                    <td className="font-mono text-[12.5px]">{fmtInZone(e.at, data.timezone, false)}{e.scheduleMode === "exact" ? <span className="ml-1 text-[11px] text-zinc-400" title="Exact time">exact</span> : null}</td>
                    <td className="text-[12.5px]"><span className="font-mono">{e.recipientLocal}</span><div className="text-[11.5px] text-zinc-500">{e.recipientTimezone}</div></td>
                    <td><Link className="hover:underline" href={`/contacts/${e.contactId}`}>{e.contactName}</Link><div className="text-[12px] text-zinc-500">{e.company}</div></td>
                    <td className="max-w-72 truncate"><Link className="hover:underline" href={`/emails/${e.id}`}>{e.subject}</Link>{e.stepNo ? <span className="ml-1.5 text-[11.5px] text-zinc-400">step {e.stepNo}</span> : null}</td>
                    <td className="font-mono text-[12px] text-zinc-600">{e.mailbox}</td>
                    <td><DraftStatusBadge status={e.status} /></td>
                    <td className="whitespace-nowrap text-right">
                      {isAdmin && e.status === "scheduled" ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setPick(e.id)}>Reschedule</Button>
                          <Button size="sm" variant="ghost" onClick={() => act(() => api(`/emails/${e.id}/unschedule`, { method: "POST" }))}>Unschedule</Button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </Table>
        )}
      </Card>

      <SchedulePicker
        open={!!pick}
        onClose={() => setPick(null)}
        draftId={pick}
        title="Reschedule"
        confirmLabel="Reschedule"
        onConfirm={async (b) => {
          await api(`/emails/${pick}/reschedule`, { body: b });
          setPick(null);
          router.refresh();
        }}
      />
    </div>
  );
}
