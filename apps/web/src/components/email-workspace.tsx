"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Monitor, Smartphone, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, Dialog, ErrorText, Field, Input, Select, Textarea, cn } from "@/components/ui";
import { DraftStatusBadge, contactName } from "@/components/shared";
import { RichEditor, hasCustomHtml, STRIP_WARNING, type RichEditorHandle } from "@/components/rich-editor";
import { editorViewFor } from "@crm/core/email/html-mode";
import { SchedulePicker } from "@/components/schedule-picker";
import { api, errMsg, fmtDate } from "@/lib/client";

export type Check = { id: string; level: "error" | "warning" | "ok"; message: string };
type Version = { id: string; version: number; event: string; actorType: string; actorName: string; comment: string | null; subject: string; createdAt: string };
type DiffPart = { value: string; added?: boolean; removed?: boolean };

export interface WorkspaceProps {
  me: { role: string; email: string };
  contact: { id: string; firstName: string | null; lastName: string | null; email: string | null; company: { name: string } | null; unsubscribed: boolean; emailStatus: string };
  mailboxes: { id: string; address: string; fromName: string | null }[];
  templates: { id: string; name: string; kind: string; subject: string; bodyHtml: string; mode: "rich" | "plain" }[];
  mergeFields: { key: string; label: string }[];
  /** whether "queue follow-ups" starts ticked */
  followUpsDefault?: boolean;
  /** set when answering an inbound message: the draft is threaded and not cold */
  replyTo?: { id: string; subject: string; mailboxId: string | null; from: string | null; text: string | null } | null;
  draft: null | {
    id: string; subject: string; bodyHtml: string; mode: "rich" | "plain"; isCold: boolean; mailboxId: string | null; templateId: string | null;
    status: string; authorType: string; authorName: string; rejectionComment: string | null; scheduledAt: string | null; sentAt?: string | null; isMine: boolean; versions: Version[];
    /** a first cold email: approving it can queue follow-ups */
    firstColdEmail?: boolean;
  };
}

function htmlToPlain(html: string) {
  return html
    .replace(/<\/p>\s*<p>/g, "\n\n")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<li>/g, "- ")
    .replace(/<\/li>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .trim();
}
function plainToHtml(text: string) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

export function ChecksList({ checks }: { checks: Check[] }) {
  if (!checks.length) return <p className="text-xs text-muted-foreground">No checks run yet.</p>;
  const order = { error: 0, warning: 1, ok: 2 };
  return (
    <ul className="space-y-1.5 text-sm">
      {[...checks].sort((a, b) => order[a.level] - order[b.level]).map((c, i) => (
        <li key={i} className="flex items-start gap-2">
          {c.level === "error" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" /> : c.level === "warning" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />}
          <span className={cn(c.level === "ok" && "text-muted-foreground")}>{c.message}</span>
        </li>
      ))}
    </ul>
  );
}

export function EmailWorkspace({ me, contact, mailboxes, templates, mergeFields, draft, replyTo, followUpsDefault }: WorkspaceProps) {
  const router = useRouter();
  const editorRef = useRef<RichEditorHandle>(null);
  const plainRef = useRef<HTMLTextAreaElement>(null);
  const isAdmin = me.role === "admin";
  const status = draft?.status ?? "draft";
  const editable = status === "draft" || status === "rejected" || (isAdmin && status === "pending_approval");
  const reviewing = isAdmin && status === "pending_approval";

  const [subject, setSubject] = useState(draft?.subject ?? (replyTo ? (/^re:/i.test(replyTo.subject) ? replyTo.subject : `Re: ${replyTo.subject}`) : ""));
  const [body, setBody] = useState(draft?.bodyHtml ?? "");
  const [mode, setMode] = useState<"rich" | "plain">(draft?.mode ?? "plain");
  // styled HTML (buttons, colours, tables) is edited as source: the visual editor would strip it
  const [htmlView, setHtmlView] = useState(() => editorViewFor(draft?.mode ?? "plain", draft?.bodyHtml ?? "") === "html");
  const [isCold, setIsCold] = useState(draft?.isCold ?? !replyTo);
  const [mailboxId, setMailboxId] = useState(draft?.mailboxId ?? replyTo?.mailboxId ?? mailboxes[0]?.id ?? "");
  const [templateId, setTemplateId] = useState<string | null>(draft?.templateId ?? null);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<{ html: string; subject: string; text: string; checks: Check[] } | null>(null);
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [showText, setShowText] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [testPrefix, setTestPrefix] = useState(true);
  const [pickId, setPickId] = useState<string | null>(draft?.id ?? null);
  const [diff, setDiff] = useState<{ templateName: string; templateVersion: number; subject: DiffPart[]; body: DiffPart[] } | null>(null);

  const touch = () => { setDirty(true); setNotice(""); };

  // live preview, debounced
  const runPreview = useCallback(
    async (network = false) => {
      try {
        const r = await api<{ html: string; subject: string; text: string; checks: Check[] }>("/emails/preview", {
          body: { contactId: contact.id, mailboxId: mailboxId || null, subject, bodyHtml: body, mode, isCold, network },
        });
        setPreview(r);
      } catch (e) {
        setError(errMsg(e));
      }
    },
    [contact.id, mailboxId, subject, body, mode, isCold],
  );
  useEffect(() => {
    const t = setTimeout(() => runPreview(false), 500);
    return () => clearTimeout(t);
  }, [runPreview]);

  useEffect(() => {
    if (draft?.id && draft.templateId) api<typeof diff>(`/emails/${draft.id}/diff`).then(setDiff).catch(() => undefined);
  }, [draft?.id, draft?.templateId, draft?.versions.length]);

  function insertToken(token: string) {
    if (mode === "rich" && !htmlView) editorRef.current?.insertText(token);
    else {
      const ta = plainRef.current;
      if (!ta) return;
      const start = ta.selectionStart ?? body.length;
      const next = body.slice(0, start) + token + body.slice(ta.selectionEnd ?? start);
      setBody(next);
      requestAnimationFrame(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = start + token.length; });
    }
    touch();
  }

  function switchView(v: "plain" | "rich" | "html") {
    const current = mode === "plain" ? "plain" : htmlView ? "html" : "rich";
    if (v === current) return;
    if (v !== "html" && mode === "rich" && hasCustomHtml(body) && !confirm(STRIP_WARNING)) return;
    if (v === "plain") setBody(htmlToPlain(body));
    else if (mode === "plain") setBody(plainToHtml(body));
    setMode(v === "plain" ? "plain" : "rich");
    setHtmlView(v === "html");
    touch();
  }

  async function save(): Promise<string> {
    const payload = { subject, bodyHtml: body, mode, isCold, mailboxId: mailboxId || null, templateId };
    if (draft?.id) {
      if (dirty) await api(`/emails/${draft.id}`, { method: "PATCH", body: payload });
      setDirty(false);
      return draft.id;
    }
    const d = await api<{ id: string }>("/emails", { body: { ...payload, contactId: contact.id, inReplyToId: replyTo?.id ?? null } });
    setDirty(false);
    return d.id;
  }

  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      const details = (e as { details?: { checks?: Check[] } }).details;
      if (details?.checks) setPreview((p) => (p ? { ...p, checks: details.checks! } : p));
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const errors = preview?.checks.filter((c) => c.level === "error").length ?? 0;
  const snippets = templates.filter((t) => t.kind === "snippet");
  const emailTemplates = templates.filter((t) => t.kind === "email");

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <div className="space-y-4">
        {status === "rejected" && draft?.rejectionComment ? (
          <div className="rounded-lg border border-[#f0d0cb] bg-[#fbecea] p-3 text-[13px] text-[#8a1c12]">
            <b>Returned by admin:</b> {draft.rejectionComment}
          </div>
        ) : null}
        {!editable ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-white px-3 py-2.5 text-[13px]">
            <DraftStatusBadge status={status} />
            <span className="text-zinc-700">
              {status === "scheduled" && draft?.scheduledAt ? <>Goes out {fmtDate(draft.scheduledAt, true)} (your time). The worker sends it when due, after re-checking unsubscribes and caps.</> : null}
              {status === "sent" ? <>Sent{draft?.sentAt ?? draft?.scheduledAt ? ` ${fmtDate((draft?.sentAt ?? draft?.scheduledAt)!, true)}` : ""}.</> : null}
              {status === "failed" ? <>Couldn&apos;t send. See the Schedule page to retry.</> : null}
              {status === "pending_approval" ? <>An admin will review it{draft?.scheduledAt ? `; preferred time ${fmtDate(draft.scheduledAt, true)}` : ""}.</> : null}
            </span>
            {isAdmin && status === "sent" && draft?.firstColdEmail ? (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                title="Queue the follow-ups (day 3 and day 7 by default) after this email, timed from when it was sent and threaded under it. They stop on any reply or bounce, and each waits for approval."
                loading={busy === "followups"}
                onClick={() => act("followups", async () => {
                  const r = await api<{ nextSendAt?: string | null }>(`/emails/${draft!.id}/follow-ups`, { method: "POST" });
                  setNotice(`Follow-ups started. The first is due ${r.nextSendAt ? fmtDate(r.nextSendAt, true) : "soon"} and will be written for approval 24 hours before.`);
                  router.refresh();
                })}
              >
                Start follow-ups
              </Button>
            ) : null}
            {isAdmin && (status === "scheduled" || status === "failed") ? (
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="outline" onClick={() => { setPickId(draft!.id); setRescheduleOpen(true); }}>Reschedule…</Button>
                <Button size="sm" variant="ghost" onClick={() => act("unschedule", async () => { await api(`/emails/${draft!.id}/unschedule`, { method: "POST" }); router.refresh(); })}>Unschedule</Button>
              </span>
            ) : null}
          </div>
        ) : null}

        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">To</span>
            <Link href={`/contacts/${contact.id}`} className="font-medium hover:underline">{contactName(contact)}</Link>
            <span className="text-muted-foreground">&lt;{contact.email ?? "no email"}&gt;</span>
            {contact.company ? <span className="text-muted-foreground">· {contact.company.name}</span> : null}
            {draft ? <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">by {draft.authorType === "claude" ? <Badge tone="purple">{draft.authorName}</Badge> : draft.authorName} <DraftStatusBadge status={status} /></span> : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From mailbox">
              <Select className="w-full" value={mailboxId} disabled={!editable} onChange={(e) => { setMailboxId(e.target.value); touch(); }}>
                <option value="">(none)</option>
                {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.fromName ? `${m.fromName} <${m.address}>` : m.address}</option>)}
              </Select>
            </Field>
            <Field label="Start from template">
              <Select
                className="w-full"
                disabled={!editable}
                value={templateId ?? ""}
                onChange={(e) => {
                  const t = emailTemplates.find((x) => x.id === e.target.value);
                  setTemplateId(t?.id ?? null);
                  if (t && (!body || confirm("Replace the current subject and body with this template?"))) {
                    setSubject(t.subject);
                    setBody(t.bodyHtml);
                    setMode(t.mode);
                    setHtmlView(t.mode === "rich" && hasCustomHtml(t.bodyHtml));
                  }
                  touch();
                }}
              >
                <option value="">(none)</option>
                {emailTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Subject" className="mt-3">
            <Input value={subject} disabled={!editable} onChange={(e) => { setSubject(e.target.value); touch(); }} placeholder="Quick question about {{company}}" />
          </Field>

          <div className="mt-3 mb-1.5 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md bg-zinc-100 p-0.5 text-xs">
              {(["plain", "rich", "html"] as const).map((v) => {
                const on = v === "plain" ? mode === "plain" : v === "html" ? mode === "rich" && htmlView : mode === "rich" && !htmlView;
                return (
                  <button key={v} type="button" disabled={!editable} onClick={() => switchView(v)} className={cn("rounded px-2.5 py-1", on ? "bg-white font-medium shadow-sm" : "text-muted-foreground")}>
                    {v === "plain" ? "Plain text" : v === "rich" ? "Rich text" : "HTML"}
                  </button>
                );
              })}
            </div>
            {editable ? (
              <>
                <Select className="h-8 text-xs" value="" onChange={(e) => { if (e.target.value) insertToken(e.target.value); }}>
                  <option value="">Insert merge field…</option>
                  {mergeFields.map((f) => <option key={f.key} value={f.key === "first_name" ? "{{first_name|there}}" : `{{${f.key}}}`}>{f.label}</option>)}
                </Select>
                {snippets.length ? (
                  <Select className="h-8 text-xs" value="" onChange={(e) => {
                    const s = snippets.find((x) => x.id === e.target.value);
                    if (!s) return;
                    if (mode === "rich" && !htmlView) editorRef.current?.insertHtml(s.bodyHtml);
                    else insertToken(mode === "rich" ? s.bodyHtml : htmlToPlain(s.bodyHtml));
                    touch();
                  }}>
                    <option value="">Insert snippet…</option>
                    {snippets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                ) : null}
              </>
            ) : null}
            <label className="ml-auto flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={isCold} disabled={!editable} onChange={(e) => { setIsCold(e.target.checked); touch(); }} /> Cold email (adds unsubscribe line + address)
            </label>
          </div>
          {mode === "rich" && !htmlView ? (
            <RichEditor ref={editorRef} value={body} editable={editable} onChange={(h) => { setBody(h); touch(); }} />
          ) : (
            <Textarea
              ref={plainRef}
              rows={htmlView ? 18 : 14}
              disabled={!editable}
              value={body}
              spellCheck={!htmlView}
              onChange={(e) => { setBody(e.target.value); touch(); }}
              placeholder={htmlView ? "<p>Hi {{first_name|there}},</p>" : "Hi {{first_name|there}},\n\n…"}
              className={htmlView ? "font-mono text-[12.5px] leading-relaxed" : "text-[14px] leading-relaxed"}
            />
          )}
          {htmlView ? <p className="mt-1.5 text-xs text-muted-foreground">This email has its own styling (buttons, colours or layout), so it opens as HTML to keep it exactly as written. The preview shows how it will look.</p> : null}
          <p className="mt-1.5 text-xs text-muted-foreground">Signature and compliance footer are added automatically. Fallbacks: {"{{first_name|there}}"}.</p>
        </Card>

        <ErrorText>{error}</ErrorText>
        {notice ? <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p> : null}

        <div className="flex flex-wrap items-center gap-2">
          {editable ? (
            <Button variant="outline" loading={busy === "save"} onClick={() => act("save", async () => {
              const id = await save();
              setNotice("Saved.");
              if (!draft?.id) router.replace(`/emails/${id}`);
              else router.refresh();
            })}>Save draft</Button>
          ) : null}

          {editable && !reviewing && !isAdmin ? (
            <Button loading={busy === "submit"} disabled={errors > 0} onClick={() => act("submit", async () => {
              const id = await save();
              await api(`/emails/${id}/submit`, { method: "POST" });
              router.push(`/emails/${id}`);
              router.refresh();
            })}>Submit for approval</Button>
          ) : null}

          {isAdmin && editable ? (
            <>
              <Button variant="accent" title="Schedules it at the next time the sending rules allow. Follow-ups are queued for a first cold email if they're on in Settings." loading={busy === "approve"} disabled={errors > 0} onClick={() => act("approve", async () => {
                const id = await save();
                await api(`/emails/${id}/approve`, { body: {} });
                router.push(reviewing ? "/approvals" : `/emails/${id}`);
                router.refresh();
              })}>Approve</Button>
              <Button variant="outline" disabled={errors > 0} loading={busy === "pick"} onClick={() => act("pick", async () => {
                const id = await save();
                setPickId(id);
                setScheduleOpen(true);
              })}>Approve &amp; schedule…</Button>
            </>
          ) : null}
          {reviewing ? <Button variant="outline" onClick={() => setRejectOpen(true)}>Reject…</Button> : null}

          {draft?.id ? (
            <span className="inline-flex items-center gap-1">
              <Button variant="ghost" loading={busy === "test"} disabled={!mailboxId} title={mailboxId ? `Sends to ${me.email}` : "Add a mailbox first"} onClick={() => act("test", async () => {
                const id = await save();
                await api(`/emails/${id}/test`, { body: { prefix: testPrefix } });
                setNotice(`Test sent to ${me.email}${testPrefix ? "" : " with the real subject"}.`);
              })}>Send test to me</Button>
              <label className="flex items-center gap-1 text-[12px] text-zinc-500" title="Adds the test prefix from Settings to the subject">
                <input type="checkbox" checked={testPrefix} onChange={(e) => setTestPrefix(e.target.checked)} /> mark as test
              </label>
            </span>
          ) : null}
          {editable ? (
            <Button variant="ghost" onClick={() => act("tpl", async () => {
              const name = prompt("Template name");
              if (!name) return;
              await api("/templates", { body: { name, kind: "email", subject, bodyHtml: body, mode } });
              setNotice(`Saved as template "${name}".`);
              router.refresh();
            })}>Save as template</Button>
          ) : null}
          {draft?.id && editable && (draft.isMine || isAdmin) ? (
            <Button variant="ghost" className="ml-auto text-red-600" onClick={() => act("del", async () => {
              if (!confirm("Delete this draft?")) return;
              await api(`/emails/${draft.id}`, { method: "DELETE" });
              router.push("/emails");
            })}>Delete</Button>
          ) : null}
        </div>
      </div>

      <div className="space-y-4">
        <Card>
          <CardHeader
            title="Preview"
            action={
              <div className="flex items-center gap-1">
                <button className={cn("rounded p-1", width === "desktop" && "bg-muted")} onClick={() => setWidth("desktop")} title="Desktop"><Monitor className="h-4 w-4" /></button>
                <button className={cn("rounded p-1", width === "mobile" && "bg-muted")} onClick={() => setWidth("mobile")} title="Mobile"><Smartphone className="h-4 w-4" /></button>
                <button className={cn("rounded px-1.5 py-0.5 text-xs", showText && "bg-muted")} onClick={() => setShowText(!showText)}>Text part</button>
              </div>
            }
          />
          <div className="border-b border-border px-4 py-2 text-sm"><span className="text-muted-foreground">Subject:</span> {preview?.subject || <i className="text-muted-foreground">empty</i>}</div>
          <div className="flex justify-center bg-zinc-100 p-3">
            {showText ? (
              <pre className="w-full max-w-[600px] whitespace-pre-wrap rounded-md bg-white p-5 font-mono text-xs leading-relaxed shadow-sm">{preview?.text}</pre>
            ) : (
              <iframe
                title="Email preview"
                sandbox=""
                className="rounded bg-white shadow-sm"
                style={{ width: width === "desktop" ? "100%" : 375, maxWidth: width === "desktop" ? 640 : 375, height: 480 }}
                srcDoc={preview?.html ? `<style>body{margin:0;padding:20px 24px}</style>${preview.html}` : ""}
              />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title={<span>Pre-send checks {errors ? <Badge tone="red">{errors} blocking</Badge> : null}</span>} action={<Button size="sm" variant="ghost" onClick={() => runPreview(true)}>Check links</Button>} />
          <div className="p-4"><ChecksList checks={preview?.checks ?? []} /></div>
        </Card>
        {diff ? (
          <Card>
            <CardHeader title={`Changes vs template “${diff.templateName}” v${diff.templateVersion}`} />
            <div className="space-y-2 p-4 text-sm">
              <div><span className="text-xs text-muted-foreground">Subject: </span>{diff.subject.map((p, i) => <span key={i} className={p.added ? "diff-add" : p.removed ? "diff-del" : ""}>{p.value}</span>)}</div>
              <div className="whitespace-pre-wrap">{diff.body.map((p, i) => <span key={i} className={p.added ? "diff-add" : p.removed ? "diff-del" : ""}>{p.value}</span>)}</div>
            </div>
          </Card>
        ) : null}
        {draft?.versions.length ? (
          <Card>
            <CardHeader title="Version history" />
            <ol className="divide-y divide-border text-sm">
              {[...draft.versions].reverse().map((v) => (
                <li key={v.id} className="px-4 py-2">
                  <span className="font-medium">v{v.version} {v.event}</span> by {v.actorType === "claude" ? <Badge tone="purple">{v.actorName}</Badge> : v.actorName}
                  <span className="ml-2 text-xs text-muted-foreground">{fmtDate(v.createdAt, true)}</span>
                  {v.comment ? <div className="text-xs text-zinc-600">“{v.comment}”</div> : null}
                </li>
              ))}
            </ol>
          </Card>
        ) : null}
      </div>

      <Dialog open={rejectOpen} onClose={() => setRejectOpen(false)} title="Reject and return to author">
        <div className="space-y-3">
          <Textarea rows={4} placeholder="What should change?" value={rejectComment} onChange={(e) => setRejectComment(e.target.value)} />
          <div className="flex justify-end">
            <Button variant="destructive" disabled={!rejectComment.trim()} loading={busy === "reject"} onClick={() => act("reject", async () => {
              if (dirty) await save();
              await api(`/emails/${draft!.id}/reject`, { body: { comment: rejectComment } });
              setRejectOpen(false);
              router.push("/approvals");
              router.refresh();
            })}>Reject</Button>
          </div>
        </div>
      </Dialog>
      <SchedulePicker
        open={rescheduleOpen}
        onClose={() => setRescheduleOpen(false)}
        draftId={pickId}
        title="Reschedule"
        confirmLabel="Reschedule"
        onConfirm={async (b) => {
          await api(`/emails/${pickId}/reschedule`, { body: b });
          setRescheduleOpen(false);
          router.refresh();
        }}
      />
      <SchedulePicker
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        draftId={pickId}
        title="Approve and schedule"
        confirmLabel="Approve & schedule"
        followUps={isCold && (draft ? draft.firstColdEmail : !replyTo) ? (followUpsDefault ?? true) : null}
        onConfirm={async (b) => {
          await api(`/emails/${pickId}/approve`, { body: b });
          setScheduleOpen(false);
          router.push(reviewing ? "/approvals" : `/emails/${pickId}`);
          router.refresh();
        }}
      />
    </div>
  );
}
