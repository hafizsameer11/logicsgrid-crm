"use client";
import { useState } from "react";
import Link from "next/link";
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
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

/** HH:MM of an instant in a zone. */
function timeIn(at: string | null, tz: string) {
  if (!at) return "09:00";
  return new Date(at).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
}

function Chip({ e, tz, draggable }: { e: Email; tz: string; draggable: boolean }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: e.id, disabled: !draggable });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      title={`${e.subject}\nRecipient time: ${e.recipientLocal ?? ""} (${e.recipientTimezone})\nFrom ${e.mailbox ?? ""}`}
      className={cn(
        "rounded-md border bg-surface px-2 py-1.5 text-[11.5px] leading-snug shadow-card",
        e.status === "sent" ? "border-zinc-200 text-zinc-500" : "border-border",
        draggable && "cursor-grab active:cursor-grabbing hover:border-border-strong",
        isDragging && "z-10 opacity-80 shadow-lg",
      )}
    >
      <div className="flex items-center gap-1 font-mono text-[11px] text-zinc-500">
        {timeIn(e.at, tz)}
        {e.status === "sent" ? <span className="text-[#185a42]">sent</span> : e.scheduleMode === "exact" ? <span>exact</span> : null}
        {e.stepNo && e.stepNo > 1 ? <span className="ml-auto rounded bg-zinc-100 px-1 text-[10.5px]">follow-up {e.stepNo - 1}</span> : null}
      </div>
      <Link href={`/emails/${e.id}`} onPointerDown={(ev) => ev.stopPropagation()} className="block truncate font-medium text-zinc-800 hover:underline">{e.contactName}</Link>
      {e.company ? <div className="truncate text-zinc-500">{e.company}</div> : null}
    </div>
  );
}

function DayColumn({ day, label, emails, used, cap, tz, isAdmin }: { day: string; label: string; emails: Email[]; used: number; cap: number; tz: string; isAdmin: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: day });
  const ratio = used / Math.max(1, cap);
  return (
    <div ref={setNodeRef} className={cn("flex w-[150px] shrink-0 flex-col rounded-lg border border-border/60 bg-zinc-50 p-1.5 transition-colors", isOver && "border-primary/40 bg-primary-soft")}>
      <div className="mb-1.5 px-1">
        <div className="text-[11.5px] font-semibold text-zinc-700">{label}</div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-200" title={`${used} of ${cap} across all mailboxes`}>
          <div className={cn("h-full rounded-full", ratio >= 1 ? "bg-[#c2410c]" : ratio >= 0.8 ? "bg-[#d97706]" : "bg-[#15803d]")} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        </div>
        <div className={cn("mt-0.5 font-mono text-[10.5px]", ratio >= 1 ? "text-[#8a4b0b]" : "text-zinc-500")}>{used}/{cap} limit</div>
      </div>
      <div className="flex min-h-16 flex-col gap-1">
        {emails.map((e) => <Chip key={e.id} e={e} tz={tz} draggable={isAdmin && e.status === "scheduled"} />)}
      </div>
    </div>
  );
}

export function ScheduleView({ data, isAdmin }: { data: Data; isAdmin: boolean }) {
  const router = useRouter();
  const [pick, setPick] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [view, setView] = useState<"calendar" | "list">("calendar");
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const failed = data.emails.filter((e) => e.status === "failed");
  const queued = data.emails.filter((e) => e.status !== "failed");
  const byDay = new Map<string, Email[]>();
  for (const e of queued) if (e.dayKey) byDay.set(e.dayKey, [...(byDay.get(e.dayKey) ?? []), e]);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); router.refresh(); } catch (e) { setError(errMsg(e)); }
  };

  // drop an email on another day: same time of day, then the sending rules have the final say
  async function onDragEnd(ev: DragEndEvent) {
    const day = ev.over?.id as string | undefined;
    const e = queued.find((x) => x.id === ev.active.id);
    if (!day || !e || e.dayKey === day) return;
    setError("");
    setNote("");
    try {
      const r = await api<{ plan: { recipientLocal: string; recipientTimezone: string; notes: string[] } }>(`/emails/${e.id}/reschedule`, {
        body: { mode: "slot", at: `${day}T${timeIn(e.at, data.timezone)}`, timezone: data.timezone },
      });
      setNote(`${e.contactName}: now ${r.plan.recipientLocal} their time (${r.plan.recipientTimezone})${r.plan.notes.length ? `. ${r.plan.notes.join(", ")}` : ""}.`);
      router.refresh();
    } catch (err) {
      setError(errMsg(err));
    }
  }

  const totals = data.days.map((d) => ({
    day: d,
    used: data.mailboxes.reduce((n, m) => n + (m.days.find((x) => x.date === d)?.used ?? 0), 0),
    cap: data.mailboxes.reduce((n, m) => n + (m.paused ? 0 : (m.days.find((x) => x.date === d)?.cap ?? 0)), 0),
  }));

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

      {note ? <p className="rounded-md bg-zinc-100 px-3 py-2 text-[13px]">{note}</p> : null}
      <Card>
        <CardHeader
          title={`Queued and sent today (${queued.length})`}
          action={
            <div className="inline-flex rounded-md bg-zinc-100 p-0.5 text-xs">
              {(["calendar", "list"] as const).map((v) => (
                <button key={v} type="button" onClick={() => setView(v)} className={cn("rounded px-2.5 py-1 capitalize", view === v ? "bg-white font-medium shadow-sm" : "text-muted-foreground")}>{v}</button>
              ))}
            </div>
          }
        />
        {view === "calendar" ? (
          <div className="p-2.5">
            {isAdmin ? <p className="mb-2 px-1 text-[12px] text-zinc-500">Drag an email to another day to move it. It keeps its time of day; business hours, the daily limit and spacing still apply.</p> : null}
            <DndContext sensors={sensors} onDragEnd={onDragEnd}>
              <div className="flex gap-2 overflow-x-auto pb-2">
                {totals.map((t) => (
                  <DayColumn key={t.day} day={t.day} label={dayLabel(t.day, data.timezone)} emails={byDay.get(t.day) ?? []} used={t.used} cap={t.cap} tz={data.timezone} isAdmin={isAdmin} />
                ))}
              </div>
            </DndContext>
          </div>
        ) : queued.length === 0 ? <Empty>Nothing scheduled. Approve emails to put them on the schedule.</Empty> : (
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
