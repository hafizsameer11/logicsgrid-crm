"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, Mail, MessageSquareReply, Repeat, StickyNote, X, XCircle } from "lucide-react";
import { Badge, Button, ErrorText, Input, Textarea, cn } from "@/components/ui";
import { ClassificationBadge, DraftStatusBadge, EmailStatusBadge } from "@/components/shared";
import { api, errMsg, fmtDate } from "@/lib/client";
import { LEAD_STAGE_LABEL, LEAD_STAGE_TONE, fitClass, type Lead } from "./meta";

type Contact = {
  id: string; firstName: string | null; lastName: string | null; title: string | null; email: string | null; emailStatus: string;
  isDecisionMaker: boolean; unsubscribed: boolean; linkedinUrl: string | null; customLine: string | null;
};
type Item = { kind: "email" | "reply" | "bounce" | "follow_up" | "note"; at: string; title: string; detail?: string | null; status?: string; id: string; who?: string | null };
type Detail = {
  lead: Lead;
  company: {
    id: string; name: string; domain: string | null; website: string | null; segment: string | null; country: string | null; city: string | null;
    size: string | null; teamSize: number | null; fitScore: number | null; tags: string[]; source: string | null; linkedinUrl: string | null;
    status: string; platform: string | null; outsourcingSignal: string; researchStatus: string; phone: string | null; sharedEmail: string | null;
    contacts: Contact[]; deals: { id: string; title: string; stage: string; lostReason: string | null }[];
  };
  timeline: Item[];
};

const KIND_ICON = { email: Mail, reply: MessageSquareReply, bounce: XCircle, follow_up: Repeat, note: StickyNote };

export function LeadDrawer({ id, onClose, onChanged, isAdmin }: { id: string | null; onClose: () => void; onChanged: () => void; isAdmin: boolean }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setError("");
    try {
      setD(await api<Detail>(`/leads/${id}`));
    } catch (e) {
      setError(errMsg(e));
    }
  }, [id]);

  useEffect(() => {
    setD(null);
    setNote("");
    setTag("");
    void load();
  }, [load]);

  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, onClose]);

  if (!id) return null;

  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError("");
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const lead = d?.lead;
  const c = d?.company;
  const excluded = c ? c.status !== "active" : false;
  const best = lead?.bestContact;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-zinc-950/20" onMouseDown={onClose}>
      <aside className="flex h-full w-full max-w-[560px] flex-col overflow-hidden border-l border-border bg-surface shadow-pop" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-semibold">{c?.name ?? "Loading…"}</h2>
            {c ? (
              <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
                {c.domain ? <a className="inline-flex items-center gap-0.5 hover:underline" href={c.website ?? `https://${c.domain}`} target="_blank" rel="noreferrer">{c.domain}<ExternalLink className="h-3 w-3" /></a> : <span>no website</span>}
                {c.linkedinUrl ? <a className="hover:underline" href={c.linkedinUrl} target="_blank" rel="noreferrer">LinkedIn</a> : null}
                <Link className="hover:underline" href={`/companies/${c.id}`}>Open company</Link>
              </div>
            ) : null}
          </div>
          {lead ? <Badge tone={LEAD_STAGE_TONE[lead.stage]} className="normal-case">{LEAD_STAGE_LABEL[lead.stage]}</Badge> : null}
          <button onClick={onClose} className="rounded p-1 hover:bg-muted" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
          <ErrorText>{error}</ErrorText>
          {c && lead ? (
            <>
              {/* quick actions */}
              <div className="flex flex-wrap gap-2">
                {best?.email && best.emailStatus && !excluded ? (
                  <Link href={`/emails/new?contactId=${best.id}`}><Button size="sm" variant="accent"><Mail className="h-3.5 w-3.5" />Email {best.name ?? best.email}</Button></Link>
                ) : null}
                {excluded ? (
                  <Button size="sm" variant="outline" loading={busy === "include"} onClick={() => act("include", () => api("/leads/bulk", { body: { action: "include", companyIds: [c.id] } }))}>Include again</Button>
                ) : (
                  <Button
                    size="sm"
                    variant="destructive"
                    loading={busy === "exclude"}
                    onClick={() => {
                      const reason = prompt("Why exclude this company?");
                      if (reason?.trim()) void act("exclude", () => api("/leads/bulk", { body: { action: "exclude", reason: reason.trim(), companyIds: [c.id] } }));
                    }}
                  >
                    Exclude…
                  </Button>
                )}
                <form
                  className="flex gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (tag.trim()) void act("tag", () => api("/leads/bulk", { body: { action: "add_tag", tag: tag.trim(), companyIds: [c.id] } })).then(() => setTag(""));
                  }}
                >
                  <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Add tag" className="h-7 w-28 text-[12px]" />
                </form>
              </div>
              {excluded && lead.excludedReason ? <p className="rounded-md bg-zinc-50 px-3 py-2 text-[12.5px]">Excluded: {lead.excludedReason}</p> : null}

              {/* details */}
              <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-[12.5px]">
                <Item label="Segment">{c.segment ?? "–"}</Item>
                <Item label="Location">{[c.city, c.country].filter(Boolean).join(", ") || "–"}</Item>
                <Item label="Size">{c.size ?? c.teamSize ?? "–"}</Item>
                <Item label="Fit">
                  {c.fitScore === null ? "–" : <span className={cn("inline-flex h-5 min-w-7 items-center justify-center rounded-[3px] px-1 font-mono text-[11.5px]", fitClass(c.fitScore))}>{c.fitScore}</span>}
                </Item>
                <Item label="Source">{c.source ?? "–"}</Item>
                <Item label="Deal">{c.deals[0] ? `${c.deals[0].stage}${c.deals[0].lostReason ? ` (${c.deals[0].lostReason.replace(/_/g, " ")})` : ""}` : "–"}</Item>
                <Item label="Last emailed">{lead.lastEmailedAt ? fmtDate(lead.lastEmailedAt, true) : "–"}</Item>
                <Item label="Next send">{lead.nextSendAt ? fmtDate(lead.nextSendAt, true) : lead.followUp?.at ? `Step ${lead.followUp.step}, ${fmtDate(lead.followUp.at)}` : "–"}</Item>
                <Item label="Replies">{lead.replies}</Item>
              </dl>
              {c.tags.length ? (
                <div className="flex flex-wrap gap-1">
                  {c.tags.map((t) => (
                    <span key={t} className="inline-flex h-5 items-center gap-1 rounded-[3px] bg-zinc-100 px-1.5 text-[11.5px] text-zinc-700">
                      {t}
                      <button
                        aria-label={`Remove tag ${t}`}
                        className="text-zinc-400 hover:text-destructive"
                        onClick={() => act("untag", () => api("/leads/bulk", { body: { action: "remove_tag", tag: t, companyIds: [c.id] } }))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              {/* contacts */}
              <section>
                <h3 className="mb-1.5 text-[12px] font-medium uppercase tracking-wide text-zinc-500">Contacts ({c.contacts.length})</h3>
                {c.contacts.length === 0 ? <p className="text-[12.5px] text-muted-foreground">No contacts yet.</p> : null}
                <ul className="divide-y divide-zinc-100 rounded-md border border-border">
                  {c.contacts.map((p) => (
                    <li key={p.id} className={cn("flex items-center gap-2 px-3 py-1.5 text-[12.5px]", best?.id === p.id && "bg-primary-soft/40")}>
                      <div className="min-w-0 flex-1">
                        <Link href={`/contacts/${p.id}`} className="font-medium hover:underline">{[p.firstName, p.lastName].filter(Boolean).join(" ") || p.email || "Unnamed"}</Link>
                        {p.isDecisionMaker ? <span className="ml-1 text-[11px] text-primary">DM</span> : null}
                        {best?.id === p.id ? <span className="ml-1 text-[11px] text-muted-foreground">best contact</span> : null}
                        <div className="truncate text-xs text-muted-foreground">{[p.title, p.email].filter(Boolean).join(" · ")}</div>
                      </div>
                      {p.unsubscribed ? <Badge tone="red">unsubscribed</Badge> : p.email ? <EmailStatusBadge status={p.emailStatus} /> : null}
                      {p.email && p.emailStatus !== "bounced" && p.emailStatus !== "invalid" && !p.unsubscribed && !excluded ? (
                        <Link href={`/emails/new?contactId=${p.id}`} className="rounded p-1 text-zinc-400 hover:bg-muted hover:text-zinc-700" aria-label="Write an email"><Mail className="h-3.5 w-3.5" /></Link>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>

              {/* timeline */}
              <section>
                <h3 className="mb-1.5 text-[12px] font-medium uppercase tracking-wide text-zinc-500">History</h3>
                <form
                  className="mb-2 space-y-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (note.trim()) void act("note", () => api("/notes", { body: { companyId: c.id, text: note.trim() } })).then(() => setNote(""));
                  }}
                >
                  <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note…" />
                  {note.trim() ? <div className="flex justify-end"><Button size="sm" loading={busy === "note"}>Add note</Button></div> : null}
                </form>
                {d.timeline.length === 0 ? <p className="text-[12.5px] text-muted-foreground">No emails, replies or notes yet.</p> : null}
                <ol className="space-y-0.5">
                  {d.timeline.map((t) => {
                    const Icon = KIND_ICON[t.kind];
                    const href = t.kind === "email" ? `/emails/${t.id}` : t.kind === "reply" || t.kind === "bounce" ? `/inbox/${t.id}` : null;
                    const body = (
                      <div className="flex gap-2 rounded-md px-2 py-1.5 hover:bg-zinc-50">
                        <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400", t.kind === "reply" && "text-primary", t.kind === "bounce" && "text-destructive")} strokeWidth={1.75} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium">{t.title}</span>
                            {t.kind === "email" && t.status ? <DraftStatusBadge status={t.status} /> : null}
                            {t.kind === "reply" ? <ClassificationBadge value={t.status ?? null} /> : null}
                            {t.kind === "follow_up" && t.status ? <Badge>{t.status}</Badge> : null}
                          </div>
                          {t.detail ? <div className="line-clamp-2 text-[12px] text-muted-foreground">{t.detail}</div> : null}
                          <div className="text-[11px] text-zinc-400">{[t.who, fmtDate(t.at, true)].filter(Boolean).join(" · ")}</div>
                        </div>
                      </div>
                    );
                    return <li key={`${t.kind}-${t.id}`}>{href ? <Link href={href}>{body}</Link> : body}</li>;
                  })}
                </ol>
              </section>
              {!isAdmin ? <p className="text-[11.5px] text-muted-foreground">Sending needs an admin's approval.</p> : null}
            </>
          ) : !error ? (
            <p className="text-[13px] text-muted-foreground">Loading…</p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-zinc-500">{label}</dt>
      <dd className="truncate">{children}</dd>
    </div>
  );
}
