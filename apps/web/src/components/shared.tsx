"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Bot, Trash2, User } from "lucide-react";
import { Badge, Button, Card, CardHeader, Empty, ErrorText, Input, Textarea, cn } from "@/components/ui";
import { api, errMsg, fmtDate } from "@/lib/client";
import { CLASS_LABEL, STAGE_LABEL, contactName, describeLog, type LogRow } from "@/lib/format";
export { CLASS_LABEL };
export { STAGE_LABEL, contactName, describeLog };

const STAGE_TONE: Record<string, "default" | "blue" | "green" | "amber" | "red" | "purple"> = {
  new: "default", researched: "blue", contacted: "blue", replied: "purple", meeting: "amber", proposal: "amber", won: "green", lost: "red",
};
export function StageBadge({ stage }: { stage: string }) {
  return <Badge tone={STAGE_TONE[stage]}>{STAGE_LABEL[stage] ?? stage}</Badge>;
}

const EMAIL_TONE: Record<string, "default" | "green" | "amber" | "red"> = { unverified: "default", valid: "green", risky: "amber", invalid: "red", bounced: "red" };
export function EmailStatusBadge({ status }: { status: string }) {
  return <Badge tone={EMAIL_TONE[status]}>{status}</Badge>;
}

const DRAFT_TONE: Record<string, "default" | "blue" | "green" | "amber" | "red" | "purple"> = {
  draft: "default", pending_approval: "amber", approved: "green", scheduled: "blue", sending: "blue", sent: "green", failed: "red", rejected: "red",
};
const DRAFT_LABEL: Record<string, string> = { pending_approval: "Awaiting approval" };

const CLASS_TONE: Record<string, "default" | "blue" | "green" | "amber" | "red" | "purple"> = {
  interested: "green", not_now: "amber", not_interested: "default", unsubscribe: "red", out_of_office: "blue", bounce: "red", other: "default",
};
export function ClassificationBadge({ value }: { value: string | null }) {
  const v = value ?? "other";
  return <Badge tone={CLASS_TONE[v] ?? "default"} className="normal-case">{CLASS_LABEL[v] ?? v}</Badge>;
}
export function DraftStatusBadge({ status }: { status: string }) {
  return <Badge tone={DRAFT_TONE[status]}>{DRAFT_LABEL[status] ?? status.replace("_", " ")}</Badge>;
}

export function ActorIcon({ actor }: { actor: string }) {
  return actor === "claude" ? <Bot className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.75} /> : <User className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />;
}


type Target = { contactId?: string; companyId?: string; dealId?: string };
type NoteRow = { id: string; text: string; actor: string; createdBy: string | null; createdAt: string | Date };
type TaskRow = { id: string; text: string; dueAt: string | Date | null; done: boolean };

export function NotesPanel({ target, notes }: { target: Target; notes: NoteRow[] }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader title="Notes" />
      <div className="space-y-2 p-3">
        <Textarea rows={2} placeholder="Add a note…" value={text} onChange={(e) => setText(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end">
          <Button
            size="sm"
            loading={busy}
            disabled={!text.trim()}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await api("/notes", { body: { ...target, text } });
                setText("");
                router.refresh();
              } catch (e) {
                setError(errMsg(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Add note
          </Button>
        </div>
      </div>
      {notes.length === 0 ? <Empty>No notes yet.</Empty> : null}
      <ul className="divide-y divide-border">
        {notes.map((n) => (
          <li key={n.id} className="group px-4 py-3 text-sm">
            <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <ActorIcon actor={n.actor} /> {n.createdBy ?? n.actor} · {fmtDate(n.createdAt, true)}
              <button
                className="ml-auto opacity-0 group-hover:opacity-100"
                title="Delete note"
                onClick={async () => {
                  if (!confirm("Delete this note?")) return;
                  await api(`/notes/${n.id}`, { method: "DELETE" });
                  router.refresh();
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="whitespace-pre-wrap">{n.text}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function TasksPanel({ target, tasks }: { target: Target; tasks: TaskRow[] }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState("");
  return (
    <Card>
      <CardHeader title="Tasks" />
      <form
        className="flex gap-2 p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          try {
            await api("/tasks", { body: { ...target, text, dueAt: due || null } });
            setText("");
            setDue("");
            router.refresh();
          } catch (err) {
            setError(errMsg(err));
          }
        }}
      >
        <Input placeholder="Follow up…" value={text} onChange={(e) => setText(e.target.value)} required />
        <Input type="date" className="w-40" value={due} onChange={(e) => setDue(e.target.value)} />
        <Button size="md">Add</Button>
      </form>
      {error ? <div className="px-3 pb-3"><ErrorText>{error}</ErrorText></div> : null}
      {tasks.length === 0 ? <Empty>No tasks.</Empty> : null}
      <ul className="divide-y divide-border">
        {tasks.map((t) => (
          <TaskItem key={t.id} task={t} />
        ))}
      </ul>
    </Card>
  );
}

export function TaskItem({ task, context }: { task: TaskRow; context?: React.ReactNode }) {
  const router = useRouter();
  const overdue = !task.done && task.dueAt && new Date(task.dueAt) < new Date();
  return (
    <li className="group flex items-center gap-3 px-4 py-2.5 text-sm">
      <input
        type="checkbox"
        checked={task.done}
        className="h-4 w-4 cursor-pointer"
        onChange={async (e) => {
          await api(`/tasks/${task.id}`, { method: "PATCH", body: { done: e.target.checked } });
          router.refresh();
        }}
      />
      <div className="min-w-0 flex-1">
        <span className={cn(task.done && "text-muted-foreground line-through")}>{task.text}</span>
        {context ? <div className="text-xs text-muted-foreground">{context}</div> : null}
      </div>
      {task.dueAt ? <span className={cn("text-xs", overdue ? "font-medium text-red-600" : "text-muted-foreground")}>{fmtDate(task.dueAt)}</span> : null}
      <button
        className="opacity-0 group-hover:opacity-100"
        title="Delete task"
        onClick={async () => {
          await api(`/tasks/${task.id}`, { method: "DELETE" });
          router.refresh();
        }}
      >
        <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
      </button>
    </li>
  );
}


export function Timeline({ items, title = "Timeline" }: { items: LogRow[]; title?: string }) {
  return (
    <Card>
      <CardHeader title={title} />
      {items.length === 0 ? <Empty>Nothing yet.</Empty> : null}
      <ol className="divide-y divide-zinc-100">
        {items.map((l) => (
          <li key={l.id} className="flex items-center gap-2 px-3.5 py-1.5 text-[12.5px]">
            <ActorIcon actor={l.actor} />
            <div className="min-w-0 flex-1 truncate">
              <span className="font-medium text-zinc-800">{l.actorName}</span> <span className="text-zinc-600">{describeLog(l)}</span>
            </div>
            <span className="whitespace-nowrap font-mono text-[11.5px] text-zinc-400">{fmtDate(l.createdAt, true)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

export function FilterBar({ facets, values, showStage = true }: { facets: { segments: string[]; countries: string[] }; values: Record<string, string | undefined>; showStage?: boolean }) {
  return (
    <form className="mb-4 flex flex-wrap items-center gap-2" method="get">
      <Input name="q" defaultValue={values.q} placeholder="Search name, domain, email" className="w-64" />
      <select name="segment" defaultValue={values.segment ?? ""} className="h-9 cursor-pointer rounded-md border border-border bg-surface px-2.5 text-[13px] shadow-[0_1px_2px_rgba(16,16,24,0.04)] hover:border-border-strong focus:outline-none">
        <option value="">All segments</option>
        {facets.segments.map((s) => <option key={s}>{s}</option>)}
      </select>
      <select name="country" defaultValue={values.country ?? ""} className="h-9 cursor-pointer rounded-md border border-border bg-surface px-2.5 text-[13px] shadow-[0_1px_2px_rgba(16,16,24,0.04)] hover:border-border-strong focus:outline-none">
        <option value="">All countries</option>
        {facets.countries.map((s) => <option key={s}>{s}</option>)}
      </select>
      {showStage ? (
        <select name="stage" defaultValue={values.stage ?? ""} className="h-9 cursor-pointer rounded-md border border-border bg-surface px-2.5 text-[13px] shadow-[0_1px_2px_rgba(16,16,24,0.04)] hover:border-border-strong focus:outline-none">
          <option value="">Any stage</option>
          {Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      ) : null}
      <select name="minFit" defaultValue={values.minFit ?? ""} className="h-9 cursor-pointer rounded-md border border-border bg-surface px-2.5 text-[13px] shadow-[0_1px_2px_rgba(16,16,24,0.04)] hover:border-border-strong focus:outline-none">
        <option value="">Any fit</option>
        <option value="80">Fit 80+</option>
        <option value="60">Fit 60+</option>
        <option value="40">Fit 40+</option>
        <option value="none">No fit score yet</option>
      </select>
      <select name="emailStatus" defaultValue={values.emailStatus ?? ""} className="h-9 cursor-pointer rounded-md border border-border bg-surface px-2.5 text-[13px] shadow-[0_1px_2px_rgba(16,16,24,0.04)] hover:border-border-strong focus:outline-none">
        <option value="">Any email status</option>
        {["unverified", "valid", "risky", "bounced"].map((s) => <option key={s}>{s}</option>)}
      </select>
      <Button variant="outline">Filter</Button>
      <Link href="?" className="text-sm text-muted-foreground hover:underline">Clear</Link>
    </form>
  );
}

export function Pager({ total, limit, offset, params }: { total: number; limit: number; offset: number; params: Record<string, string | undefined> }) {
  if (total <= limit) return <div className="px-4 py-2 text-xs text-muted-foreground">{total} total</div>;
  const mk = (o: number) => "?" + new URLSearchParams({ ...Object.fromEntries(Object.entries(params).filter(([, v]) => v) as [string, string][]), offset: String(o) }).toString();
  return (
    <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
      <span>{offset + 1}–{Math.min(offset + limit, total)} of {total}</span>
      <span className="flex gap-2">
        {offset > 0 ? <Link className="hover:underline" href={mk(Math.max(0, offset - limit))}>Previous</Link> : null}
        {offset + limit < total ? <Link className="hover:underline" href={mk(offset + limit)}>Next</Link> : null}
      </span>
    </div>
  );
}
