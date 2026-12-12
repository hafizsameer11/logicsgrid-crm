"use client";
import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, ErrorText, Input, Select, cn } from "@/components/ui";
import { ApiError, api, errMsg } from "@/lib/client";
import { fmtInZone } from "@/lib/format";

export type ScheduleBody = {
  mode: "slot" | "exact" | "now";
  at: string | null;
  timezone: string | null;
  preset?: "next_weekday_morning" | "tomorrow_morning" | null;
  weekdaysOnly?: boolean;
  followUps?: boolean;
};

type Plan = {
  at: string;
  mode: string;
  notes: string[];
  recipientTimezone: string;
  mailboxTimezone: string;
  recipientLocal: string;
  mailboxLocal: string;
  capForDay: number;
};

const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** YYYY-MM-DDTHH:MM for "day offset from today at hh:mm" (wall time, no zone). */
function localStamp(dayOffset: number, hh: number, weekday?: number) {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  if (weekday) {
    const cur = ((d.getDay() + 6) % 7) + 1;
    d.setDate(d.getDate() + ((weekday - cur + 7) % 7 || 7));
  }
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(hh)}:00`;
}

/**
 * Pick when an email goes out. Three ways:
 *  - next available time (rules decide)
 *  - not before a time (rules decide, starting there)
 *  - exactly at a time (refused, with the next allowed time, if it breaks a rule)
 * Times can be read in the recipient's zone, the mailbox's zone or yours.
 * Shows a live preview from the server, so what you see is what will happen.
 */
export function SchedulePicker({
  open, onClose, draftId, title, confirmLabel, onConfirm, followUps,
}: {
  open: boolean;
  onClose: () => void;
  draftId: string | null;
  title: string;
  confirmLabel: string;
  onConfirm: (body: ScheduleBody) => Promise<void>;
  /** show "queue follow-ups" (first cold emails only); the value is the default */
  followUps?: boolean | null;
}) {
  const [kind, setKind] = useState<"weekday" | "tomorrow" | "next" | "after" | "exact" | "now">("weekday");
  const [weekdaysOnly, setWeekdaysOnly] = useState(true);
  const [withFollowUps, setWithFollowUps] = useState(followUps ?? false);
  const [at, setAt] = useState(localStamp(1, 9));
  const [zone, setZone] = useState<"recipient" | "mailbox" | "mine">("recipient");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [problem, setProblem] = useState<{ message: string; suggestion?: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const myTz = useMemo(browserTz, []);

  const body: ScheduleBody = {
    mode: kind === "exact" ? "exact" : kind === "now" ? "now" : "slot",
    at: kind === "after" || kind === "exact" ? at || null : null,
    timezone: zone === "mine" ? myTz : zone,
    preset: kind === "weekday" ? "next_weekday_morning" : kind === "tomorrow" ? "tomorrow_morning" : null,
    weekdaysOnly: kind === "now" ? false : weekdaysOnly,
    ...(followUps != null ? { followUps: kind === "now" ? false : withFollowUps } : {}),
  };

  useEffect(() => {
    if (!open || !draftId) return;
    let stop = false;
    const t = setTimeout(async () => {
      setProblem(null);
      try {
        const p = await api<Plan>(`/emails/${draftId}/schedule-preview`, { body });
        if (!stop) setPlan(p);
      } catch (e) {
        if (stop) return;
        setPlan(null);
        const details = e instanceof ApiError ? (e.details as { suggestion?: string } | undefined) : undefined;
        setProblem({ message: errMsg(e), suggestion: details?.suggestion });
      }
    }, 250);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draftId, kind, at, zone, weekdaysOnly]);

  const opt = (k: typeof kind, label: string, hint: string) => (
    <label className={cn("flex cursor-pointer gap-2.5 rounded-md border px-3 py-2", kind === k ? "border-ink bg-zinc-50" : "border-border hover:bg-zinc-50")}>
      <input type="radio" className="mt-0.5" checked={kind === k} onChange={() => setKind(k)} />
      <span><span className="block text-[13px] font-medium">{label}</span><span className="block text-[12px] text-zinc-500">{hint}</span></span>
    </label>
  );

  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className="space-y-3">
        <div className="grid gap-1.5">
          {opt("weekday", "Next weekday, 9am their time", "Monday to Friday morning in the recipient's time zone.")}
          {opt("tomorrow", "Tomorrow morning", "9am tomorrow in the recipient's time zone, or the next allowed time after.")}
          {opt("next", "Next available time", "The earliest moment the sending rules allow.")}
          {opt("after", "Not before…", "Rules still apply, starting from your time.")}
          {opt("exact", "Exactly at…", "Sends at that minute. Refused if it breaks a hard rule.")}
          {opt("now", "Send now (internal test)", "Goes within a minute. Ignores business hours, the daily cap and spacing. Use it for your own addresses, not prospects.")}
        </div>

        {kind === "after" || kind === "exact" ? (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
              <Select value={zone} onChange={(e) => setZone(e.target.value as typeof zone)} className="w-48">
                <option value="recipient">Recipient&apos;s time</option>
                <option value="mailbox">Mailbox time</option>
                <option value="mine">My time ({myTz})</option>
              </Select>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: "Tomorrow 09:00", v: localStamp(1, 9) },
                { label: "Tomorrow 14:00", v: localStamp(1, 14) },
                { label: "Next Mon 09:00", v: localStamp(0, 9, 1) },
                { label: "Next Tue 10:00", v: localStamp(0, 10, 2) },
              ].map((q) => (
                <button key={q.label} type="button" onClick={() => setAt(q.v)} className="rounded-[4px] border border-border px-2 py-0.5 text-[12px] text-zinc-600 hover:bg-zinc-50">{q.label}</button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={weekdaysOnly && kind !== "now"} disabled={kind === "now"} onChange={(e) => setWeekdaysOnly(e.target.checked)} /> Weekdays only
          </label>
          {followUps != null ? (
            <label className="flex items-center gap-2" title="Written 24 hours before they're due and sent for approval. Stop on any reply, bounce or unsubscribe.">
              <input type="checkbox" checked={withFollowUps && kind !== "now"} disabled={kind === "now"} onChange={(e) => setWithFollowUps(e.target.checked)} /> Queue follow-ups on day 3 and day 7
            </label>
          ) : null}
        </div>

        <div className="rounded-md border border-border bg-zinc-50 px-3 py-2.5 text-[12.5px]">
          {plan ? (
            <>
              <div className="text-zinc-500">Goes out</div>
              <div className="text-[14px] font-medium text-zinc-900">{plan.recipientLocal} <span className="font-normal text-zinc-500">recipient time ({plan.recipientTimezone})</span></div>
              <div className="mt-1 grid grid-cols-[110px_1fr] gap-y-0.5 text-zinc-600">
                <span className="text-zinc-500">Your time</span><span className="font-mono text-[12px]">{fmtInZone(plan.at, myTz)}</span>
                <span className="text-zinc-500">Mailbox time</span><span className="font-mono text-[12px]">{plan.mailboxLocal} · {plan.mailboxTimezone}</span>
                <span className="text-zinc-500">Cap that day</span><span className="font-mono text-[12px]">{plan.capForDay}</span>
                {plan.notes.length ? (<><span className="text-zinc-500">Moved by</span><span>{plan.notes.join(", ")}</span></>) : null}
              </div>
            </>
          ) : problem ? (
            <div className="space-y-2">
              <div className="text-destructive">{problem.message}</div>
              {problem.suggestion ? (
                <Button size="sm" variant="outline" onClick={() => { setKind("exact"); setZone("mine"); setAt(toLocalInput(problem.suggestion!)); }}>Use the suggested time</Button>
              ) : null}
            </div>
          ) : (
            <span className="text-zinc-500">Working out the time…</span>
          )}
        </div>

        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="accent" loading={busy} disabled={!plan} onClick={async () => {
            setBusy(true);
            setError("");
            try { await onConfirm(body); } catch (e) { setError(errMsg(e)); }
            setBusy(false);
          }}>{confirmLabel}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
