"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, CardHeader, Empty, ErrorText, Table } from "@/components/ui";
import { api, errMsg, fmtDate } from "@/lib/client";
import type { Check } from "@/components/email-workspace";

type Row = { id: string; subject: string; to: string | null; contactName: string | null; company: string | null; mailbox: string | null; authorType: string; authorName: string; scheduledAt: string | null; checks: Check[]; updatedAt: string; templateName: string | null };
type Other = { id: string; action: string; payload: Record<string, unknown>; requesterName: string; requestedBy: string; createdAt: string };

export function Queue({ emails, other }: { emails: Row[]; other: Other[] }) {
  const router = useRouter();
  const [sel, setSel] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const all = sel.length === emails.length && emails.length > 0;
  return (
    <div className="space-y-5">
      <ErrorText>{error}</ErrorText>
      {result ? <p className="rounded-md bg-zinc-100 px-3 py-2 text-sm">{result}</p> : null}
      <Card>
        <CardHeader
          title={`Emails (${emails.length})`}
          action={
            <Button size="sm" variant="success" disabled={!sel.length} loading={busy} onClick={async () => {
              if (!confirm(`Approve ${sel.length} email(s)? Each is re-checked; failures stay in the queue.`)) return;
              setBusy(true);
              setError("");
              try {
                const r = await api<{ id: string; ok: boolean; error?: string }[]>("/emails/bulk-approve", { body: { ids: sel } });
                const failed = r.filter((x) => !x.ok);
                setResult(`${r.length - failed.length} approved.${failed.length ? ` ${failed.length} failed: ${failed.map((f) => f.error).join("; ")}` : ""}`);
                setSel([]);
                router.refresh();
              } catch (e) {
                setError(errMsg(e));
              } finally {
                setBusy(false);
              }
            }}>Approve selected ({sel.length})</Button>
          }
        />
        {emails.length === 0 ? <Empty>Queue is empty.</Empty> : (
          <Table>
            <thead>
              <tr>
                <th className="w-8"><input type="checkbox" checked={all} onChange={(e) => setSel(e.target.checked ? emails.map((x) => x.id) : [])} /></th>
                <th>Subject</th><th>Recipient</th><th>From</th><th>Author</th><th>Checks</th><th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {emails.map((e) => {
                const errs = e.checks.filter((c) => c.level === "error").length;
                const warns = e.checks.filter((c) => c.level === "warning").length;
                return (
                  <tr key={e.id} className="hover:bg-zinc-50">
                    <td><input type="checkbox" checked={sel.includes(e.id)} onChange={(ev) => setSel(ev.target.checked ? [...sel, e.id] : sel.filter((x) => x !== e.id))} /></td>
                    <td><Link className="font-medium hover:underline" href={`/emails/${e.id}`}>{e.subject || "(no subject)"}</Link>{e.templateName ? <div className="text-xs text-muted-foreground">from {e.templateName}</div> : null}</td>
                    <td>{e.contactName}<div className="text-xs text-muted-foreground">{e.to} · {e.company}</div></td>
                    <td className="text-xs">{e.mailbox}</td>
                    <td>{e.authorType === "claude" ? <Badge tone="purple">{e.authorName}</Badge> : e.authorName}</td>
                    <td>{errs ? <Badge tone="red">{errs} errors</Badge> : warns ? <Badge tone="amber">{warns} warnings</Badge> : <Badge tone="green">clean</Badge>}</td>
                    <td className="text-xs text-muted-foreground">{fmtDate(e.updatedAt, true)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader title={`Other requests (${other.length})`} />
        {other.length === 0 ? <Empty>No pending deletes or enrolments.</Empty> : (
          <ul className="divide-y divide-border">
            {other.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                <div className="flex-1">
                  <div><b>{a.action.replace(/_/g, " ")}</b>: {String(a.payload.entity ?? "")} × {Array.isArray(a.payload.ids) ? a.payload.ids.length : 0}</div>
                  <div className="text-xs text-muted-foreground">requested by {a.requesterName} · {fmtDate(a.createdAt, true)} · ids: {Array.isArray(a.payload.ids) ? (a.payload.ids as string[]).join(", ") : ""}</div>
                </div>
                <Button size="sm" variant="outline" onClick={async () => {
                  const comment = prompt("Reason (optional)") ?? undefined;
                  await api(`/approvals/${a.id}/decide`, { body: { decision: "reject", comment } });
                  router.refresh();
                }}>Reject</Button>
                <Button size="sm" variant="destructive" onClick={async () => {
                  if (!confirm("Approve? Records are soft-deleted.")) return;
                  try {
                    await api(`/approvals/${a.id}/decide`, { body: { decision: "approve" } });
                    router.refresh();
                  } catch (e) {
                    setError(errMsg(e));
                  }
                }}>Approve</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
