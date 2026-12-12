"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorText, Field, Input, PageHeader, Select, Table, Textarea, cn } from "@/components/ui";
import { api, errMsg, fmtDate } from "@/lib/client";

type Step = { delayDays: number; sendTime: string | null; subject: string; bodyTemplate: string; mode: "plain" | "rich"; threaded: boolean };
type Enrollment = {
  id: string; status: string; currentStep: number; nextSendAt: string | null; stopReason: string | null; createdAt: string;
  contact: { id: string; firstName: string | null; lastName: string | null; email: string | null; company: { name: string } | null };
  mailbox: { address: string } | null;
};
type Sequence = {
  id: string; name: string; description: string | null; mailboxId: string | null; draftLeadHours: number; stopOnReply: boolean; status: string;
  steps: (Step & { stepNo: number })[]; enrollments: Enrollment[];
};

const blankStep = (i: number): Step => ({
  delayDays: i === 0 ? 0 : 3,
  sendTime: "09:30",
  subject: "",
  bodyTemplate: i === 0 ? "Hi {{first_name|there}},\n\n" : "Hi {{first_name|there}},\n\nJust floating this back up in case it got buried.\n",
  mode: "plain",
  threaded: i > 0,
});

const ENROLL_TONE: Record<string, "default" | "blue" | "green" | "amber" | "red"> = {
  active: "blue", paused: "amber", completed: "default", replied: "green", bounced: "red", unsubscribed: "red", stopped: "default",
};

export function SequenceEditor({ sequence, mailboxes, mergeFields, isAdmin }: {
  sequence: Sequence | null; mailboxes: { id: string; address: string }[]; mergeFields: string[]; isAdmin: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(sequence?.name ?? "");
  const [description, setDescription] = useState(sequence?.description ?? "");
  const [mailboxId, setMailboxId] = useState(sequence?.mailboxId ?? "");
  const [lead, setLead] = useState(sequence?.draftLeadHours ?? 24);
  const [stopOnReply, setStopOnReply] = useState(sequence?.stopOnReply ?? true);
  const [steps, setSteps] = useState<Step[]>(sequence?.steps.map(({ delayDays, sendTime, subject, bodyTemplate, mode, threaded }) => ({ delayDays, sendTime, subject, bodyTemplate, mode, threaded })) ?? [blankStep(0), blankStep(1)]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [dirty, setDirty] = useState(false);

  const setStep = (i: number, patch: Partial<Step>) => { setSteps(steps.map((s, k) => (k === i ? { ...s, ...patch } : s))); setDirty(true); };
  let day = 0;
  const dayOf = steps.map((s) => (day += s.delayDays));
  const enrollments = sequence?.enrollments ?? [];
  const counts = enrollments.reduce<Record<string, number>>((a, e) => ({ ...a, [e.status]: (a[e.status] ?? 0) + 1 }), {});

  const save = async () => {
    setBusy(true);
    setError("");
    const body = { name, description: description || null, mailboxId: mailboxId || null, draftLeadHours: lead, stopOnReply, steps };
    try {
      if (sequence) {
        await api(`/sequences/${sequence.id}`, { method: "PATCH", body });
        setDirty(false);
        router.refresh();
      } else {
        const s = await api<{ id: string }>("/sequences", { body });
        router.replace(`/sequences/${s.id}`);
      }
    } catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };

  return (
    <>
      <PageHeader
        title={sequence ? sequence.name : "New sequence"}
        description={<Link href="/sequences" className="hover:text-zinc-900">← Sequences</Link>}
        actions={
          <div className="flex gap-2">
            {sequence && isAdmin ? (
              <Button variant="outline" onClick={async () => { await api(`/sequences/${sequence.id}/status`, { body: { status: sequence.status === "active" ? "paused" : "active" } }); router.refresh(); }}>
                {sequence.status === "active" ? "Pause sequence" : "Resume sequence"}
              </Button>
            ) : null}
            {sequence ? <Button variant="outline" onClick={() => setEnrollOpen(true)}>Enroll contacts…</Button> : null}
            <Button loading={busy} onClick={save} disabled={sequence ? !dirty : false}>{sequence ? "Save changes" : "Create sequence"}</Button>
          </div>
        }
      />
      <ErrorText>{error}</ErrorText>
      {sequence?.status === "paused" ? <div className="mb-3 rounded-md border border-[#f1dcbf] bg-[#fbf1e4] px-3 py-2 text-[12.5px] text-[#8a4b0b]">Paused: no new steps are drafted until you resume. Already scheduled emails still go out unless you unschedule them.</div> : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="space-y-0">
          {steps.map((s, i) => (
            <div key={i}>
              {i > 0 ? (
                <div className="flex items-center gap-2 py-2 pl-4 text-[12.5px] text-zinc-500">
                  <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Wait
                  <Input type="number" min={0} max={90} className="h-7 w-14 px-2" value={s.delayDays} onChange={(e) => setStep(i, { delayDays: Number(e.target.value) })} />
                  days after the previous email is sent
                  {s.delayDays === 0 ? <span className="text-[#8a4b0b]">(same day)</span> : null}
                </div>
              ) : null}
              <Card>
                <div className="flex min-h-10 items-center gap-3 border-b border-border px-3.5">
                  <span className="font-mono text-[12px] text-zinc-400">Step {i + 1}</span>
                  <span className="text-[12.5px] text-zinc-500">Day {dayOf[i]}</span>
                  <span className="ml-auto flex items-center gap-2 text-[12.5px] text-zinc-600">
                    Send around
                    <Input type="time" className="h-7 w-28 px-2" value={s.sendTime ?? ""} onChange={(e) => setStep(i, { sendTime: e.target.value || null })} />
                    <span className="text-zinc-400">recipient time</span>
                  </span>
                  {steps.length > 1 ? <button className="text-zinc-400 hover:text-destructive" title="Remove step" onClick={() => { setSteps(steps.filter((_, k) => k !== i)); setDirty(true); }}><Trash2 className="h-3.5 w-3.5" /></button> : null}
                </div>
                <div className="space-y-2.5 p-3.5">
                  {i > 0 ? (
                    <label className="flex items-center gap-2 text-[12.5px] text-zinc-700">
                      <input type="checkbox" checked={s.threaded} onChange={(e) => setStep(i, { threaded: e.target.checked })} />
                      Reply in the same thread (subject becomes &ldquo;Re: {steps[0]?.subject || "…"}&rdquo;)
                    </label>
                  ) : null}
                  {i === 0 || !s.threaded ? (
                    <Field label="Subject"><Input value={s.subject} onChange={(e) => setStep(i, { subject: e.target.value })} placeholder="Quick question about {{company}}" /></Field>
                  ) : null}
                  <Field label="Body">
                    <Textarea rows={i === 0 ? 8 : 5} className="font-sans" value={s.bodyTemplate} onChange={(e) => setStep(i, { bodyTemplate: e.target.value })} />
                  </Field>
                  <div className="text-[11.5px] text-zinc-400">Merge fields: {mergeFields.map((f) => `{{${f}}}`).join(" ")}. The signature, unsubscribe line and business address are added on send.</div>
                </div>
              </Card>
            </div>
          ))}
          {steps.length < 8 ? (
            <button className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong text-[12.5px] text-zinc-600 hover:bg-white" onClick={() => { setSteps([...steps, blankStep(steps.length)]); setDirty(true); }}>
              <Plus className="h-3.5 w-3.5" /> Add follow-up
            </button>
          ) : null}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Settings" />
            <div className="space-y-3 p-3.5">
              <Field label="Name"><Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} placeholder="UK design agencies, Q1" /></Field>
              <Field label="Description"><Textarea rows={2} value={description} onChange={(e) => { setDescription(e.target.value); setDirty(true); }} /></Field>
              <Field label="Send from">
                <Select className="w-full" value={mailboxId} onChange={(e) => { setMailboxId(e.target.value); setDirty(true); }}>
                  <option value="">First active mailbox</option>
                  {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.address}</option>)}
                </Select>
              </Field>
              <Field label="Draft each step ahead of time (hours)">
                <Input type="number" min={1} max={168} value={lead} onChange={(e) => { setLead(Number(e.target.value)); setDirty(true); }} />
              </Field>
              <p className="text-[12px] text-zinc-500">Steps are written as drafts this long before they&apos;re due, so you can approve them. Nothing sends unapproved.</p>
              <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={stopOnReply} onChange={(e) => { setStopOnReply(e.target.checked); setDirty(true); }} /> Stop for a contact when they reply</label>
              <p className="text-[12px] text-zinc-500">Bounces and unsubscribes always stop it. Out-of-office replies don&apos;t.</p>
            </div>
          </Card>
          {sequence ? (
            <Card>
              <CardHeader title="Contacts" />
              <div className="grid grid-cols-3 divide-x divide-border text-center">
                {[["Active", (counts.active ?? 0) + (counts.paused ?? 0)], ["Replied", counts.replied ?? 0], ["Finished", counts.completed ?? 0]].map(([l, v]) => (
                  <div key={l} className="py-2.5"><div className="font-mono text-[18px]">{v}</div><div className="text-[11.5px] text-zinc-500">{l}</div></div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      </div>

      {sequence ? (
        <Card className="mt-4">
          <CardHeader title={`Enrolled (${enrollments.length})`} />
          {enrollments.length === 0 ? <Empty>No one enrolled yet.</Empty> : (
            <Table>
              <thead><tr><th>Contact</th><th>Status</th><th>Next step</th><th>Next send</th><th>Mailbox</th><th>Enrolled</th><th></th></tr></thead>
              <tbody>
                {enrollments.map((e) => (
                  <tr key={e.id}>
                    <td><Link className="hover:underline" href={`/contacts/${e.contact.id}`}>{[e.contact.firstName, e.contact.lastName].filter(Boolean).join(" ") || e.contact.email}</Link><div className="text-[12px] text-zinc-500">{e.contact.company?.name}</div></td>
                    <td><Badge tone={ENROLL_TONE[e.status] ?? "default"} dot>{e.status}</Badge>{e.stopReason ? <div className="text-[11.5px] text-zinc-500">{e.stopReason}</div> : null}</td>
                    <td className="font-mono text-[12.5px]">{e.status === "active" || e.status === "paused" ? `${e.currentStep} of ${steps.length}` : "–"}</td>
                    <td className="font-mono text-[12px] text-zinc-600">{e.status === "active" && e.nextSendAt ? fmtDate(e.nextSendAt, true) : ""}</td>
                    <td className="font-mono text-[12px] text-zinc-600">{e.mailbox?.address}</td>
                    <td className="font-mono text-[12px] text-zinc-500">{fmtDate(e.createdAt)}</td>
                    <td className="whitespace-nowrap text-right">
                      {isAdmin && e.status === "active" ? <Button size="sm" variant="ghost" onClick={async () => { await api(`/enrollments/${e.id}/status`, { body: { status: "paused" } }); router.refresh(); }}>Pause</Button> : null}
                      {isAdmin && e.status === "paused" ? <Button size="sm" variant="ghost" onClick={async () => { await api(`/enrollments/${e.id}/status`, { body: { status: "active" } }); router.refresh(); }}>Resume</Button> : null}
                      {isAdmin && (e.status === "active" || e.status === "paused") ? <Button size="sm" variant="ghost" onClick={async () => { await api(`/enrollments/${e.id}/status`, { body: { status: "stopped" } }); router.refresh(); }}>Stop</Button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}

      {sequence ? <EnrollDialog open={enrollOpen} onClose={() => setEnrollOpen(false)} sequenceId={sequence.id} mailboxes={mailboxes} defaultMailbox={sequence.mailboxId ?? ""} isAdmin={isAdmin} /> : null}
    </>
  );
}

type ContactRow = { id: string; firstName: string | null; lastName: string | null; email: string | null; emailStatus: string; unsubscribed?: boolean; company: { name: string; country: string | null; segment: string | null } | null };

function EnrollDialog({ open, onClose, sequenceId, mailboxes, defaultMailbox, isAdmin }: {
  open: boolean; onClose: () => void; sequenceId: string; mailboxes: { id: string; address: string }[]; defaultMailbox: string; isAdmin: boolean;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ContactRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mailboxId, setMailboxId] = useState(defaultMailbox);
  const [startAt, setStartAt] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      try {
        const r = await api<{ items: ContactRow[] }>(`/contacts?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`);
        setRows(r.items);
      } catch (e) { setError(errMsg(e)); }
    }, 200);
    return () => clearTimeout(t);
  }, [open, q]);

  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };

  return (
    <Dialog open={open} onClose={onClose} title="Enroll contacts" wide>
      <div className="space-y-3">
        <Input placeholder="Search name, email or company" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-72 overflow-y-auto rounded-md border border-border">
          {rows.length === 0 ? <Empty>No contacts match.</Empty> : (
            <table className="w-full text-[12.5px]">
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className={cn("cursor-pointer border-b border-zinc-100 hover:bg-zinc-50", !c.email && "opacity-50")} onClick={() => c.email && toggle(c.id)}>
                    <td className="w-8 px-2.5 py-1.5"><input type="checkbox" disabled={!c.email} checked={picked.has(c.id)} readOnly /></td>
                    <td className="py-1.5">{[c.firstName, c.lastName].filter(Boolean).join(" ") || "—"}</td>
                    <td className="py-1.5 font-mono text-[12px] text-zinc-600">{c.email ?? "no email"}</td>
                    <td className="py-1.5 text-zinc-600">{c.company?.name}</td>
                    <td className="py-1.5 pr-2.5 text-right text-zinc-500">{c.company?.country}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Send from">
            <Select className="w-full" value={mailboxId} onChange={(e) => setMailboxId(e.target.value)}>
              <option value="">Sequence default</option>
              {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.address}</option>)}
            </Select>
          </Field>
          <Field label="Start the first step (optional, your time)"><Input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} /></Field>
        </div>
        <p className="text-[12px] text-zinc-500">Unsubscribed, bounced and already-enrolled contacts are skipped. {isAdmin ? "" : "An admin approves the enrollment first."}</p>
        <ErrorText>{error}</ErrorText>
        {result ? <div className="rounded-md border border-border bg-zinc-50 px-3 py-2 text-[12.5px]">{result}</div> : null}
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-[12.5px] text-zinc-500">{picked.size} selected</span>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="accent" loading={busy} disabled={picked.size === 0} onClick={async () => {
            setBusy(true);
            setError("");
            try {
              const r = await api<{ status?: string; enrolled: number; skipped: { contactId: string; reason: string }[] }>("/enrollments", {
                body: { sequenceId, contactIds: [...picked], mailboxId: mailboxId || null, startAt: startAt ? new Date(startAt).toISOString() : null },
              });
              setResult(r.status === "pending_approval" ? "Sent for approval." : `Enrolled ${r.enrolled}.${r.skipped.length ? ` Skipped ${r.skipped.length}: ${[...new Set(r.skipped.map((s) => s.reason))].join(", ")}.` : ""}`);
              setPicked(new Set());
              router.refresh();
            } catch (e) { setError(errMsg(e)); }
            setBusy(false);
          }}>{isAdmin ? `Enroll ${picked.size || ""}` : "Request enrollment"}</Button>
        </div>
      </div>
    </Dialog>
  );
}
