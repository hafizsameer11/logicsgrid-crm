"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Bookmark, Trash2 } from "lucide-react";
import { Badge, Button, Card, Dialog, Empty, ErrorText, Field, Input, Table, cn } from "@/components/ui";
import { EmailStatusBadge, Pager } from "@/components/shared";
import { api, errMsg } from "@/lib/client";
import { relDay } from "@/lib/format";
import { LEAD_STAGE_LABEL, LEAD_STAGE_ORDER, LEAD_STAGE_TONE, SIZE_BANDS, fitClass, type Lead } from "./meta";
import { LeadDrawer } from "./drawer";
import { BulkDialog, type BulkKind } from "./bulk";

type Facet = { value: string; count: number };
type View = { id: string; name: string; filters: Record<string, unknown> };
export type Today = {
  date: string; timezone: string; canStillSend: number; cap: number; used: number;
  mailboxes: { address: string; used: number; cap: number; remaining: number; paused: boolean }[];
  queuedToday: number; repliesToAnswer: number; followUpsDue: number; followUpsAwaitingApproval: number;
};

const selectCls = "h-8 cursor-pointer rounded-md border border-border-strong bg-surface pl-2 pr-7 text-[13px] hover:border-zinc-400 focus:border-primary focus:outline-none";

export function Workspace(props: {
  data: { items: Lead[]; total: number; limit: number; offset: number; stageCounts: Record<string, number> };
  categories: { key: string; label: string; count: number }[];
  today: Today;
  views: View[];
  facets: { countries: Facet[]; sources: Facet[]; tags: Facet[] };
  templates: { id: string; name: string }[];
  mailboxes: { id: string; address: string }[];
  params: Record<string, string>;
  offset: number;
  isAdmin: boolean;
}) {
  const { data, params } = props;
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [bulk, setBulk] = useState<BulkKind | null>(null);
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const [viewsOpen, setViewsOpen] = useState(false);

  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) (v === null || v === "" ? next.delete(k) : next.set(k, v));
    next.delete("offset");
    const s = next.toString();
    return s ? `/leads?${s}` : "/leads";
  };
  const go = (change: Record<string, string | null>) => {
    setSelected(new Set());
    setAllMatching(false);
    router.push(href(change));
  };

  const ids = data.items.map((x) => x.id);
  const allOnPage = ids.length > 0 && ids.every((id) => selected.has(id));
  const count = allMatching ? data.total : selected.size;
  const target = allMatching ? { query: params } : { companyIds: [...selected] };
  const category = params.category ?? "all";
  const stage = params.stage ?? "";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-3">
          {/* category tabs */}
          <div className="flex flex-wrap gap-x-1 border-b border-border">
            {props.categories.map((c) => (
              <Link
                key={c.key}
                href={href({ category: c.key === "all" ? null : c.key, stage: null })}
                onClick={() => setSelected(new Set())}
                className={cn(
                  "-mb-px flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[13px] text-zinc-600 hover:text-zinc-900",
                  category === c.key ? "border-ink font-medium text-zinc-900" : "border-transparent",
                )}
              >
                {c.label}
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">{c.count}</span>
              </Link>
            ))}
          </div>
          {/* stage pills */}
          <div className="flex flex-wrap gap-1.5">
            {LEAD_STAGE_ORDER.map((s) => {
              const n = data.stageCounts[s] ?? 0;
              const on = stage === s;
              return (
                <button
                  key={s}
                  onClick={() => go({ stage: on ? null : s })}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12px]",
                    on ? "border-ink bg-ink text-white" : "border-border bg-surface text-zinc-700 hover:border-border-strong",
                    !n && !on && "opacity-50",
                  )}
                >
                  {LEAD_STAGE_LABEL[s]}
                  <span className={cn("font-mono text-[11px] tabular-nums", on ? "text-zinc-300" : "text-zinc-400")}>{n}</span>
                </button>
              );
            })}
          </div>
          <Filters params={params} facets={props.facets} onApply={go} onViews={() => setViewsOpen(true)} views={props.views} />
        </div>
        <TodayPanel today={props.today} />
      </div>

      {notice ? (
        <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-surface px-3 py-2 text-[13px]">
          <div className="min-w-0">{notice}</div>
          <button className="text-xs text-muted-foreground hover:underline" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      ) : null}

      <Card>
        {count > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-zinc-50 px-3 py-2 text-[12.5px]">
            <span className="font-medium">{count} selected</span>
            {!allMatching && allOnPage && data.total > ids.length ? (
              <button className="text-primary hover:underline" onClick={() => setAllMatching(true)}>Select all {data.total} matching</button>
            ) : null}
            {allMatching ? <button className="text-primary hover:underline" onClick={() => { setAllMatching(false); setSelected(new Set()); }}>Clear selection</button> : null}
            <span className="flex-1" />
            <Button size="sm" variant="accent" onClick={() => setBulk("create_drafts")}>Create drafts…</Button>
            <Button size="sm" variant="outline" onClick={() => setBulk("submit")}>Submit for approval</Button>
            <Button size="sm" variant="outline" onClick={() => setBulk("tag")}>Tag…</Button>
            <Button size="sm" variant="outline" onClick={() => setBulk("set_fit")}>Set fit…</Button>
            <Button size="sm" variant="outline" onClick={() => setBulk("exclude")}>Exclude…</Button>
            <Button size="sm" variant="outline" onClick={() => setBulk("export")}>Export CSV</Button>
          </div>
        ) : null}
        {data.items.length === 0 ? (
          <Empty>No leads match these filters.</Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all on this page"
                    checked={allOnPage}
                    onChange={() => {
                      setAllMatching(false);
                      setSelected(allOnPage ? new Set() : new Set(ids));
                    }}
                  />
                </th>
                <SortTh label="Company" k="company" params={params} href={href} />
                <th>Segment</th>
                <SortTh label="Country" k="country" params={params} href={href} />
                <SortTh label="Size" k="size" params={params} href={href} />
                <SortTh label="Fit" k="fit" params={params} href={href} />
                <th>Best contact</th>
                <th>Email</th>
                <SortTh label="Stage" k="stage" params={params} href={href} />
                <SortTh label="Last emailed" k="last_emailed" params={params} href={href} />
                <SortTh label="Next send" k="next_send" params={params} href={href} />
                <SortTh label="Replies" k="replies" params={params} href={href} />
              </tr>
            </thead>
            <tbody>
              {data.items.map((l) => (
                <tr key={l.id} className={cn("cursor-pointer", selected.has(l.id) && "bg-primary-soft/40")} onClick={() => setOpen(l.id)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`Select ${l.name}`}
                      checked={allMatching || selected.has(l.id)}
                      onChange={() => {
                        setAllMatching(false);
                        const n = new Set(selected);
                        if (n.has(l.id)) n.delete(l.id);
                        else n.add(l.id);
                        setSelected(n);
                      }}
                    />
                  </td>
                  <td className="max-w-[190px]">
                    <div className="truncate font-medium">{l.name}</div>
                    <div className="truncate text-xs text-muted-foreground">{l.domain ?? "no website"}</div>
                  </td>
                  <td className="max-w-[120px] truncate text-[12.5px] text-zinc-600" title={l.segment ?? undefined}>{l.segment ?? "–"}</td>
                  <td className="whitespace-nowrap text-[12.5px]" title={l.city ?? undefined}>{l.country ?? "–"}</td>
                  <td className="whitespace-nowrap text-[12.5px] tabular-nums">{l.size ?? "–"}</td>
                  <td>
                    {l.fitScore === null ? <span className="text-zinc-400">–</span> : (
                      <span className={cn("inline-flex h-5 min-w-7 items-center justify-center rounded-[3px] px-1 font-mono text-[11.5px] tabular-nums", fitClass(l.fitScore))}>{l.fitScore}</span>
                    )}
                  </td>
                  <td className="max-w-[150px]">
                    {l.bestContact ? (
                      <>
                        <div className="truncate">{l.bestContact.name ?? "–"}{l.bestContact.isDecisionMaker ? <span className="ml-1 text-[11px] text-primary" title="Decision maker">DM</span> : null}</div>
                        <div className="truncate text-xs text-muted-foreground">{l.bestContact.title}</div>
                      </>
                    ) : <span className="text-xs text-muted-foreground">No contact</span>}
                  </td>
                  <td className="max-w-[230px]">
                    {l.bestContact?.email ? (
                      <div className="flex items-center gap-1.5">
                        <span className="max-w-[140px] truncate text-[12.5px]" title={l.bestContact.email}>{l.bestContact.email}</span>
                        {l.bestContact.emailStatus ? <EmailStatusBadge status={l.bestContact.emailStatus} /> : <Badge tone="red">unusable</Badge>}
                      </div>
                    ) : <span className="text-xs text-muted-foreground">–</span>}
                  </td>
                  <td>
                    <div className="flex items-center gap-1">
                      <Badge tone={LEAD_STAGE_TONE[l.stage]} className="normal-case">{LEAD_STAGE_LABEL[l.stage] ?? l.stage}</Badge>
                      {l.flags.bounced ? <Badge tone="red" dot={false} className="normal-case">bounced</Badge> : null}
                      {l.flags.notInterested ? <Badge dot={false} className="normal-case">not interested</Badge> : null}
                    </div>
                  </td>
                  <td className="whitespace-nowrap text-[12.5px]">{relDay(l.lastEmailedAt) || "–"}</td>
                  <td className="whitespace-nowrap text-[12.5px]">
                    {l.nextSendAt ? relDay(l.nextSendAt) : l.followUp?.at ? <span title={l.followUp.sequence ?? ""}>Step {l.followUp.step}, {relDay(l.followUp.at)}</span> : "–"}
                  </td>
                  <td className="text-[12.5px] tabular-nums">{l.replies || "–"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pager total={data.total} limit={data.limit} offset={props.offset} params={params} />
      </Card>

      <LeadDrawer id={open} onClose={() => setOpen(null)} onChanged={() => router.refresh()} isAdmin={props.isAdmin} />
      <BulkDialog
        kind={bulk}
        count={count}
        target={target}
        templates={props.templates}
        mailboxes={props.mailboxes}
        tags={props.facets.tags.map((t) => t.value)}
        onClose={() => setBulk(null)}
        onDone={(msg) => {
          setBulk(null);
          setNotice(msg);
          setSelected(new Set());
          setAllMatching(false);
          router.refresh();
        }}
      />
      <ViewsDialog open={viewsOpen} onClose={() => setViewsOpen(false)} views={props.views} params={params} onChanged={() => router.refresh()} />
    </div>
  );
}

function SortTh({ label, k, params, href }: { label: string; k: string; params: Record<string, string>; href: (c: Record<string, string | null>) => string }) {
  const sort = params.sort ?? "fit";
  const active = sort === k;
  const defaultDesc = ["fit", "replies", "last_emailed"].includes(k);
  const dir = params.dir ?? (defaultDesc ? "desc" : "asc");
  const nextDir = active ? (dir === "desc" ? "asc" : "desc") : defaultDesc ? "desc" : "asc";
  return (
    <th>
      <Link href={href({ sort: k === "fit" && nextDir === "desc" ? null : k, dir: nextDir === (defaultDesc ? "desc" : "asc") ? null : nextDir })} className={cn("inline-flex items-center gap-0.5 hover:text-zinc-900", active && "text-zinc-900")}>
        {label}
        {active ? dir === "desc" ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" /> : null}
      </Link>
    </th>
  );
}

function TodayPanel({ today }: { today: Today }) {
  const pct = today.cap ? Math.min(100, Math.round((today.used / today.cap) * 100)) : 0;
  return (
    <Card className="w-full p-3 sm:w-[300px]">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[13px] font-medium">Today</h3>
        <span className="text-[11.5px] text-muted-foreground">{today.timezone}</span>
      </div>
      <div className="mb-2">
        <div className="flex items-baseline justify-between text-[12.5px]">
          <span className="text-zinc-600">Can still send</span>
          <span className="font-mono text-[15px] font-semibold tabular-nums">{today.canStillSend}</span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-100" title={`${today.used} of ${today.cap} used across mailboxes (warm-up limits)`}>
          <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{today.used} of {today.cap} used across {today.mailboxes.length} mailbox{today.mailboxes.length === 1 ? "" : "es"}</div>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center">
        <Link href="/schedule" className="rounded-md bg-zinc-50 px-1 py-1.5 hover:bg-zinc-100">
          <dd className="font-mono text-[15px] font-semibold tabular-nums">{today.queuedToday}</dd>
          <dt className="text-[11px] text-muted-foreground">Queued today</dt>
        </Link>
        <Link href="/inbox" className="rounded-md bg-zinc-50 px-1 py-1.5 hover:bg-zinc-100">
          <dd className={cn("font-mono text-[15px] font-semibold tabular-nums", today.repliesToAnswer > 0 && "text-primary")}>{today.repliesToAnswer}</dd>
          <dt className="text-[11px] text-muted-foreground">Replies to answer</dt>
        </Link>
        <Link href="/approvals" className="rounded-md bg-zinc-50 px-1 py-1.5 hover:bg-zinc-100" title={`${today.followUpsAwaitingApproval} follow-up${today.followUpsAwaitingApproval === 1 ? "" : "s"} waiting for approval`}>
          <dd className="font-mono text-[15px] font-semibold tabular-nums">{today.followUpsDue}</dd>
          <dt className="text-[11px] text-muted-foreground">Follow-ups due</dt>
        </Link>
      </dl>
    </Card>
  );
}

function Filters({ params, facets, onApply, onViews, views }: {
  params: Record<string, string>;
  facets: { countries: Facet[]; sources: Facet[]; tags: Facet[] };
  onApply: (c: Record<string, string | null>) => void;
  onViews: () => void;
  views: View[];
}) {
  const router = useRouter();
  const key = JSON.stringify(params);
  return (
    <form
      key={key}
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const v = (k: string) => (String(f.get(k) ?? "").trim() || null);
        onApply({ q: v("q"), country: v("country"), size: v("size"), fitMin: v("fitMin"), emailStatus: v("emailStatus"), source: v("source"), tags: v("tags"), hasLinkedin: v("hasLinkedin") });
      }}
    >
      <Input name="q" defaultValue={params.q} placeholder="Company, domain or person" className="w-56" />
      <select name="country" defaultValue={params.country ?? ""} className={selectCls}>
        <option value="">Any country</option>
        {facets.countries.map((c) => <option key={c.value} value={c.value}>{c.value} ({c.count})</option>)}
      </select>
      <select name="size" defaultValue={params.size ?? ""} className={selectCls}>
        <option value="">Any size</option>
        {SIZE_BANDS.map((s) => <option key={s} value={s}>{s} people</option>)}
      </select>
      <Input name="fitMin" type="number" min={0} max={100} defaultValue={params.fitMin} placeholder="Fit ≥" className="w-20" />
      <select name="emailStatus" defaultValue={params.emailStatus ?? ""} className={selectCls}>
        <option value="">Any email</option>
        <option value="valid">Verified</option>
        <option value="risky">Catch-all / risky</option>
        <option value="unverified">Unverified</option>
        <option value="none">No usable email</option>
      </select>
      <select name="source" defaultValue={params.source ?? ""} className={selectCls}>
        <option value="">Any source</option>
        {facets.sources.map((c) => <option key={c.value} value={c.value}>{c.value}</option>)}
      </select>
      <select name="tags" defaultValue={params.tags ?? ""} className={selectCls}>
        <option value="">Any tag</option>
        {facets.tags.map((c) => <option key={c.value} value={c.value}>{c.value} ({c.count})</option>)}
      </select>
      <select name="hasLinkedin" defaultValue={params.hasLinkedin ?? ""} className={selectCls}>
        <option value="">LinkedIn: any</option>
        <option value="true">Has LinkedIn</option>
        <option value="false">No LinkedIn</option>
      </select>
      <Button variant="outline">Filter</Button>
      <Link href="/leads" className="text-sm text-muted-foreground hover:underline">Clear</Link>
      <span className="flex-1" />
      {views.length ? (
        <select
          className={selectCls}
          value=""
          onChange={(e) => {
            const v = views.find((x) => x.id === e.target.value);
            if (!v) return;
            const q = new URLSearchParams(Object.entries(v.filters).filter(([, x]) => x !== null && x !== undefined && x !== "").map(([k, x]) => [k, Array.isArray(x) ? x.join(",") : String(x)]));
            router.push(q.toString() ? `/leads?${q}` : "/leads");
          }}
        >
          <option value="">Saved views…</option>
          {views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={onViews}><Bookmark className="h-3.5 w-3.5" />Save view</Button>
    </form>
  );
}

function describeFilters(p: Record<string, string>) {
  const out: string[] = [];
  if (p.category) out.push(p.category);
  if (p.stage) out.push(LEAD_STAGE_LABEL[p.stage] ?? p.stage);
  for (const k of ["country", "size", "source", "tags", "q"]) if (p[k]) out.push(p[k]!);
  if (p.emailStatus) out.push(p.emailStatus === "valid" ? "verified" : p.emailStatus);
  if (p.fitMin) out.push(`fit ≥ ${p.fitMin}`);
  if (p.hasLinkedin) out.push(p.hasLinkedin === "true" ? "has LinkedIn" : "no LinkedIn");
  return out.join(", ");
}

function ViewsDialog({ open, onClose, views, params, onChanged }: { open: boolean; onClose: () => void; views: View[]; params: Record<string, string>; onChanged: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useMemo(() => describeFilters(params), [params]);
  return (
    <Dialog open={open} onClose={onClose} title="Saved views">
      <div className="space-y-3">
        <Field label="Save the current filters as">
          <div className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={current || "All leads"} />
            <Button
              loading={busy}
              disabled={!name.trim() && !current}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  const { sort: _s, dir: _d, ...filters } = params;
                  await api("/leads/views", { body: { name: name.trim() || current, filters } });
                  setName("");
                  onChanged();
                } catch (e) {
                  setError(errMsg(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save
            </Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{current ? `Filters: ${current}.` : "No filters set."} Saving with an existing name replaces it.</p>
        </Field>
        <ErrorText>{error}</ErrorText>
        {views.length ? (
          <ul className="divide-y divide-zinc-100 rounded-md border border-border">
            {views.map((v) => (
              <li key={v.id} className="flex items-center gap-2 px-3 py-1.5 text-[13px]">
                <span className="flex-1 truncate">{v.name}</span>
                <button
                  className="rounded p-1 text-zinc-400 hover:bg-muted hover:text-destructive"
                  aria-label={`Delete ${v.name}`}
                  onClick={async () => {
                    if (!confirm(`Delete the view "${v.name}"?`)) return;
                    try {
                      await api(`/leads/views/${v.id}`, { method: "DELETE" });
                      onChanged();
                    } catch (e) {
                      setError(errMsg(e));
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Dialog>
  );
}

