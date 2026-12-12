"use client";
import { useState } from "react";
import Link from "next/link";
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { cn } from "@/components/ui";
import { STAGE_LABEL } from "@/components/shared";
import { api, errMsg } from "@/lib/client";

type Deal = {
  id: string; title: string; stage: string; value: number | null; currency: string; nextStep: string | null;
  company: { id: string; name: string; country: string | null; fitScore: number | null };
  _count: { tasks: number };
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
    try {
      await api(`/deals/${id}/stage`, { body: { stage: to } });
      setError("");
    } catch (err) {
      setCols(prev);
      setError(errMsg(err));
    }
  }

  return (
    <>
      {error ? <p className="mb-3 text-sm text-red-600">{error}</p> : null}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="flex gap-3 overflow-x-auto pb-4">
          {cols.map((c) => <Column key={c.stage} col={c} />)}
        </div>
      </DndContext>
    </>
  );
}
