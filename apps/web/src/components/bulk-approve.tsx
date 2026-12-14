"use client";
import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, ErrorText, cn } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

type Result = { id: string; ok: boolean; error?: string; scheduledAt?: string | null; followUps?: string | null };
type PreviewRow = { id: string; to: string | null; company: string | null; mailbox: string | null; at?: string; recipientLocal?: string; recipientTimezone?: string; error?: string };

/** Local YYYY-MM-DD for today + n days (your calendar; each email is then placed in its recipient's morning). */
function dayKey(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return { key: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, label: d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }), weekday: ((d.getDay() + 6) % 7) + 1 };
}

/** The next three weekdays, e.g. Mon-Wed. */
function defaultSpread(days: ReturnType<typeof dayKey>[]) {
  return days.filter((d) => d.weekday <= 5).slice(0, 3).map((d) => d.key);
}

/**
 * Approve a batch with one scheduling choice. Each email is still checked on its own (verification,
 * pre-send checks); failures stay in the queue and are listed.
 */
export function BulkApproveDialog({ open, onClose, ids, followUpsDefault, onDone }: {
  open: boolean;
  onClose: () => void;
  ids: string[];
  followUpsDefault: boolean;
  onDone: (summary: string) => void;
}) {
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => dayKey(i + 1)), []);
  const [kind, setKind] = useState<"auto" | "weekday" | "tomorrow" | "next" | "spread">("auto");
  const [spread, setSpread] = useState<string[]>(() => defaultSpread(days));
  const [weekdaysOnly, setWeekdaysOnly] = useState(true);
  const [followUps, setFollowUps] = useState(followUpsDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const perDay = spread.length ? Math.ceil(ids.length / spread.length) : 0;
  const body = useMemo(
    () => ({
      ids,
      mode: "slot",
      weekdaysOnly: kind === "auto" ? true : weekdaysOnly,
      followUps,
      ...(kind === "auto" ? { spread: "weekdays" } : {}),
      ...(kind === "spread" ? { spreadDays: spread } : {}),
      ...(kind === "weekday" ? { preset: "next_weekday_morning" } : kind === "tomorrow" ? { preset: "tomorrow_morning" } : {}),
    }),
    [ids, kind, weekdaysOnly, followUps, spread],
  );
  // show the resulting send times before anything is approved
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    if (!open || (kind === "spread" && !spread.length)) {
      setPreview(null);
      return;
    }
    let live = true;
    setPreviewing(true);
    const t = setTimeout(async () => {
      try {
        const r = await api<PreviewRow[]>("/emails/bulk-approve/preview", { body });
        if (live) setPreview(r);
      } catch (e) {
        if (live) setError(errMsg(e));
      } finally {
        if (live) setPreviewing(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, body, kind, spread.length]);
  const byDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of preview ?? []) if (r.at) {
      const k = new Date(r.at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()];
  }, [preview]);
  const problems = (preview ?? []).filter((r) => r.error);
  const opt = (k: typeof kind, label: string, hint: string) => (
    <label className={cn("flex cursor-pointer gap-2.5 rounded-md border px-3 py-2", kind === k ? "border-ink bg-zinc-50" : "border-border hover:bg-zinc-50")}>
      <input type="radio" className="mt-0.5" checked={kind === k} onChange={() => setKind(k)} />
      <span><span className="block text-[13px] font-medium">{label}</span><span className="block text-[12px] text-zinc-500">{hint}</span></span>
    </label>
  );

  return (
    <Dialog open={open} onClose={onClose} title={`Approve ${ids.length} email${ids.length === 1 ? "" : "s"}`}>
      <div className="space-y-3">
        <div className="grid gap-1.5">
          {opt("auto", "Spread across weekdays", "Fills each weekday up to the mailbox's daily limit (with warm-up), from the next weekday morning in each recipient's time zone.")}
          {opt("spread", "Spread across chosen days", "Shares them out evenly over the days you pick, mornings in each recipient's time zone.")}
          {opt("weekday", "Next weekday, 9am their time", "All on the next Monday to Friday morning, spaced by the mailbox rules.")}
          {opt("tomorrow", "Tomorrow morning", "9am tomorrow in each recipient's time zone.")}
          {opt("next", "Next available time", "As soon as the sending rules allow.")}
        </div>

        {kind === "spread" ? (
          <div>
            <div className="flex flex-wrap gap-1.5">
              {days.map((d) => {
                const on = spread.includes(d.key);
                const weekend = d.weekday > 5;
                return (
                  <button
                    key={d.key}
                    type="button"
                    disabled={weekend && weekdaysOnly}
                    onClick={() => setSpread(on ? spread.filter((x) => x !== d.key) : [...spread, d.key].sort())}
                    className={cn("rounded-[4px] border px-2 py-1 text-[12px]", on ? "border-ink bg-ink text-white" : "border-border text-zinc-600 hover:bg-zinc-50", weekend && weekdaysOnly && "opacity-40")}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[12px] text-zinc-500">
              {spread.length ? `About ${perDay} a day over ${spread.length} day${spread.length === 1 ? "" : "s"}. The daily cap and spacing still apply, so an over-full day spills over.` : "Pick at least one day."}
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={kind === "auto" || weekdaysOnly} disabled={kind === "auto"} onChange={(e) => {
              setWeekdaysOnly(e.target.checked);
              if (e.target.checked) setSpread(spread.filter((k) => (days.find((d) => d.key === k)?.weekday ?? 1) <= 5));
            }} /> Weekdays only
          </label>
          <label className="flex items-center gap-2" title="For first cold emails. Written 24 hours before they're due and sent for approval; stop on any reply, bounce or unsubscribe.">
            <input type="checkbox" checked={followUps} onChange={(e) => setFollowUps(e.target.checked)} /> Queue follow-ups on day 3 and day 7
          </label>
        </div>

        <div className="rounded-md border border-border">
          <div className="flex items-center justify-between border-b border-border bg-zinc-50 px-3 py-1.5 text-[12px]">
            <span className="font-medium">Send times</span>
            <span className="text-zinc-500">{previewing ? "Working out…" : byDay.map(([d, n]) => `${d}: ${n}`).join(" · ")}</span>
          </div>
          <ul className="max-h-52 divide-y divide-zinc-100 overflow-y-auto text-[12.5px]">
            {(preview ?? []).map((r) => (
              <li key={r.id} className="flex items-center gap-2 px-3 py-1">
                <span className="min-w-0 flex-1 truncate">{r.company ?? r.to}<span className="text-zinc-400"> · {r.to}</span></span>
                {r.error ? (
                  <span className="text-[#8a1c12]">{r.error}</span>
                ) : (
                  <span className="whitespace-nowrap font-mono text-[11.5px] text-zinc-600" title={`${r.recipientLocal} in ${r.recipientTimezone}`}>
                    {r.at ? new Date(r.at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
                  </span>
                )}
              </li>
            ))}
            {!preview && !previewing ? <li className="px-3 py-2 text-zinc-500">Pick a choice to see the times.</li> : null}
          </ul>
          <p className="border-t border-border px-3 py-1.5 text-[11.5px] text-zinc-500">
            Your time. Hover a time for the recipient's. {problems.length ? `${problems.length} won't be approved, see above.` : ""}
          </p>
        </div>

        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="success" loading={busy} disabled={(kind === "spread" && !spread.length) || previewing} onClick={async () => {
            setBusy(true);
            setError("");
            try {
              const r = await api<Result[]>("/emails/bulk-approve", { body });
              const failed = r.filter((x) => !x.ok);
              const withFollowUps = r.filter((x) => x.followUps === "added").length;
              onDone(
                `${r.length - failed.length} approved and scheduled.` +
                  (followUps ? ` Follow-ups queued for ${withFollowUps}.` : "") +
                  (failed.length ? ` ${failed.length} not approved: ${failed.map((f) => f.error).join("; ")}` : ""),
              );
            } catch (e) {
              setError(errMsg(e));
            } finally {
              setBusy(false);
            }
          }}>Approve {ids.length}</Button>
        </div>
      </div>
    </Dialog>
  );
}
