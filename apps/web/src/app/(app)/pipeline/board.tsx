"use client";
import { useState } from "react";
import Link from "next/link";
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { AlertTriangle, CalendarClock, Send } from "lucide-react";
import { Button, Dialog, Select, cn } from "@/components/ui";
import { STAGE_LABEL } from "@/components/shared";
import { api, errMsg } from "@/lib/client";
import { LOST_REASON_LABEL, relDay } from "@/lib/format";

type Deal = {
  id: string; title: string; stage: string; value: number | null; currency: string; nextStep: string | null; lostReason: string | null;
  company: { id: string; name: string; country: string | null; fitScore: number | null };
  _count: { tasks: number };
  outreach: {
    lastSent: { subject: string; at: string; to: string } | null;
    next: { at: string; kind: "scheduled" | "awaiting_approval" | "follow_up"; stepNo: number | null } | null;
    badEmails: string[];
  };
};
type Col = { stage: string; deals: Deal[] };

function Card({ deal }: { deal: Deal }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: deal.id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      className={cn("cursor-grab rounded-lg border border-border bg-surface p-3 text-[13px] shadow-card transition-shadow hover:border-border-strong hover:shadow-pop active:cursor-grabbing", isDragging && "z-10 opacity-80 shadow-lg")}
    >
      <Link href={`/companies/${deal.company.id}`} className="font-medium hover:underline" onPointerDown={(e) => e.stopPropagation()}>
        {deal.company.name}
      </Link>
      {deal.title !== deal.company.name ? <div className="text-xs text-zinc-600">{deal.title}</div> : null}
      <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {deal.company.country ? <span>{deal.company.country}</span> : null}
        {deal.company.fitScore != null ? <span>fit {deal.company.fitScore}</span> : null}
        {deal.value ? <span>{deal.currency} {deal.value.toLocaleString()}</span> : null}
        {deal._count.tasks ? <span>{deal._count.tasks} task{deal._count.tasks > 1 ? "s" : ""}</span> : null}
      </div>
      {deal.nextStep ? <div className="mt-1 text-xs text-zinc-600">→ {deal.nextStep}</div> : null}
      <Outreach deal={deal} />
    </div>
  );
}

function Outreach({ deal }: { deal: Deal }) {
  const o = deal.outreach;
  if (!o.lastSent && !o.next && !o.badEmails.length && !deal.lostReason) return null;
  const what = o.next?.stepNo && o.next.stepNo > 1 ? `Follow-up ${o.next.stepNo - 1}` : "Email";
  const overdue = o.next && new Date(o.next.at).getTime() < Date.now();
  const nextLabel = o.next
    ? o.next.kind === "scheduled"
      ? `${what} goes ${relDay(o.next.at)}`
      : o.next.kind === "awaiting_approval"
        ? `${what} waiting for approval`
        : overdue
          ? `${what} due now, being written`
          : `${what} due ${relDay(o.next.at)}`
    : null;
  return (
    <div className="mt-2 space-y-0.5 border-t border-border pt-1.5 text-[11.5px] leading-snug text-zinc-600">
      {o.badEmails.length ? (
        <div className="flex items-center gap-1 font-medium text-[#a1281e]" title="Follow-ups to these addresses were stopped">
          <AlertTriangle className="h-3 w-3 shrink-0" /> Bad email: {o.badEmails.join(", ")}
        </div>
      ) : null}
      {deal.lostReason ? <div className="text-zinc-500">Lost: {LOST_REASON_LABEL[deal.lostReason] ?? deal.lostReason}</div> : null}
      {o.lastSent ? (
        <div className="flex items-start gap-1" title={o.lastSent.subject}>
          <Send className="mt-[2px] h-3 w-3 shrink-0 text-zinc-400" />
          <span className="min-w-0 truncate">Sent {relDay(o.lastSent.at)} to {o.lastSent.to}: {o.lastSent.subject}</span>
        </div>
      ) : null}
      {nextLabel ? (
        <div className="flex items-center gap-1">
          <CalendarClock className="h-3 w-3 shrink-0 text-zinc-400" /> {nextLabel}
        </div>
      ) : null}
    </div>
  );
}

function Column({ col }: { col: Col }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.stage });
  return (
    <div ref={setNodeRef} className={cn("flex w-[272px] shrink-0 flex-col rounded-xl border border-border/60 bg-zinc-100/70 p-2.5 transition-colors", isOver && "border-primary/40 bg-primary-soft")}>
      <div className="mb-2.5 flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-600">
        {STAGE_LABEL[col.stage]} <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-500 ring-1 ring-border tabular-nums">{col.deals.length}</span>
      </div>
      <div className="flex min-h-24 flex-col gap-2">
        {col.deals.map((d) => <Card key={d.id} deal={d} />)}
      </div>
    </div>
  );
}

export function Board({ initial }: { initial: Col[] }) {
  const [cols, setCols] = useState(initial);
  const [error, setError] = useState("");
  const [lost, setLost] = useState<{ id: string; reason: string; prev: Col[] } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  async function onDragEnd(e: DragEndEvent) {
    const to = e.over?.id as string | undefined;
    const id = e.active.id as string;
    if (!to) return;
    const from = cols.find((c) => c.deals.some((d) => d.id === id));
    if (!from || from.stage === to) return;
    const deal = from.deals.find((d) => d.id === id)!;
    const prev = cols;
    setCols(cols.map((c) =>
      c.stage === from.stage ? { ...c, deals: c.deals.filter((d) => d.id !== id) } : c.stage === to ? { ...c, deals: [{ ...deal, stage: to }, ...c.deals] } : c,
    ));
    // a lost deal asks why, so the reason can be reported on later
    if (to === "lost") {
      setLost({ id, reason: "not_interested", prev });
      return;
    }
    try {
      await api(`/deals/${id}/stage`, { body: { stage: to } });
      setError("");
    } catch (err) {
      setCols(prev);
      setError(errMsg(err));
    }
  }

  async function confirmLost() {
    if (!lost) return;
    try {
      await api(`/deals/${lost.id}/stage`, { body: { stage: "lost", lostReason: lost.reason } });
      setCols((cs) => cs.map((c) => ({ ...c, deals: c.deals.map((d) => (d.id === lost.id ? { ...d, lostReason: lost.reason } : d)) })));
      setError("");
    } catch (err) {
      setCols(lost.prev);
      setError(errMsg(err));
    }
    setLost(null);
  }

  return (
    <>
      {error ? <p className="mb-3 text-sm text-red-600">{error}</p> : null}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="flex gap-3 overflow-x-auto pb-4">
          {cols.map((c) => <Column key={c.stage} col={c} />)}
        </div>
      </DndContext>
      <Dialog open={!!lost} onClose={() => { if (lost) setCols(lost.prev); setLost(null); }} title="Why was it lost?">
        <div className="space-y-3">
          <Select className="w-full" value={lost?.reason ?? ""} onChange={(e) => lost && setLost({ ...lost, reason: e.target.value })}>
            {Object.entries(LOST_REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => { if (lost) setCols(lost.prev); setLost(null); }}>Cancel</Button>
            <Button onClick={confirmLost}>Move to Lost</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
