"use client";
import { useEffect, useState } from "react";
import { Button, Dialog, ErrorText, Field, Input, Select } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

export type BulkKind = "create_drafts" | "submit" | "tag" | "set_fit" | "exclude" | "export";
type Target = { companyIds: string[] } | { query: Record<string, string> };

const TITLE: Record<BulkKind, string> = {
  create_drafts: "Create drafts from a template",
  submit: "Submit drafts for approval",
  tag: "Add or remove a tag",
  set_fit: "Set fit score",
  exclude: "Exclude from outreach",
  export: "Export CSV",
};

export function BulkDialog({ kind, count, target, templates, mailboxes, tags, onClose, onDone }: {
  kind: BulkKind | null;
  count: number;
  target: Target;
  templates: { id: string; name: string }[];
  mailboxes: { id: string; address: string }[];
  tags: string[];
  onClose: () => void;
  onDone: (notice: React.ReactNode) => void;
}) {
  const [templateId, setTemplateId] = useState("");
  const [mailboxId, setMailboxId] = useState("");
  const [submit, setSubmit] = useState(false);
  const [includeContacted, setIncludeContacted] = useState(false);
  const [tag, setTag] = useState("");
  const [tagMode, setTagMode] = useState<"add_tag" | "remove_tag">("add_tag");
  const [fit, setFit] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    setBusy(false);
  }, [kind]);
  if (!kind) return null;
  const leads = `${count} lead${count === 1 ? "" : "s"}`;

  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      return await api<Record<string, unknown>>("/leads/bulk", { body: { ...target, ...body } });
    } catch (e) {
      setError(errMsg(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const go = async () => {
    if (kind === "create_drafts") {
      const r = await run({ action: "create_drafts", templateId, mailboxId: mailboxId || null, submit, includeContacted });
      if (!r) return;
      const reasons = Object.entries((r.skippedByReason as Record<string, number>) ?? {});
      onDone(
        <div>
          <span className="font-medium">{String(r.created)} draft{r.created === 1 ? "" : "s"} created</span>
          {submit ? <span> and sent for approval</span> : <span>. They're on the Emails page as drafts.</span>}
          {reasons.length ? (
            <span className="text-muted-foreground"> {String(r.skipped)} skipped: {reasons.map(([k, v]) => `${v} ${k}`).join(", ")}.</span>
          ) : null}
        </div>,
      );
    } else if (kind === "submit") {
      const r = await run({ action: "submit" });
      if (!r) return;
      const failed = (r.failed as { company: string; reason: string }[]) ?? [];
      onDone(
        <div>
          <span className="font-medium">{String(r.submitted)} sent for approval.</span>
          {Number(r.noDraft) ? <span className="text-muted-foreground"> {String(r.noDraft)} had no draft to submit.</span> : null}
          {failed.length ? <span className="text-muted-foreground"> {failed.length} failed checks: {failed.slice(0, 5).map((f) => `${f.company} (${f.reason})`).join("; ")}{failed.length > 5 ? "…" : ""}</span> : null}
        </div>,
      );
    } else if (kind === "tag") {
      const r = await run({ action: tagMode, tag });
      if (r) onDone(<span>Tag “{tag.toLowerCase()}” {tagMode === "add_tag" ? "added to" : "removed from"} {String(r.changed)} compan{r.changed === 1 ? "y" : "ies"}.</span>);
    } else if (kind === "set_fit") {
      const r = await run({ action: "set_fit", fitScore: Number(fit) });
      if (r) onDone(<span>Fit score set to {fit} on {String(r.changed)} compan{r.changed === 1 ? "y" : "ies"}.</span>);
    } else if (kind === "exclude") {
      const r = await run({ action: "exclude", reason });
      if (r) onDone(<span>{String(r.changed)} excluded.{Number(r.emailsCancelled) ? ` ${String(r.emailsCancelled)} unsent email${r.emailsCancelled === 1 ? " was" : "s were"} cancelled.` : ""}</span>);
    } else if (kind === "export") {
      const r = await run({ action: "export" });
      if (!r) return;
      const blob = new Blob([String(r.csv)], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = String(r.filename);
      a.click();
      URL.revokeObjectURL(a.href);
      onDone(<span>Exported {leads} to {String(r.filename)}.</span>);
    }
  };

  const valid =
    kind === "create_drafts" ? Boolean(templateId)
    : kind === "tag" ? Boolean(tag.trim())
    : kind === "set_fit" ? fit !== "" && Number(fit) >= 0 && Number(fit) <= 100
    : kind === "exclude" ? Boolean(reason.trim())
    : true;

  return (
    <Dialog open onClose={onClose} title={TITLE[kind]}>
      <div className="space-y-3 text-[13px]">
        <p className="text-muted-foreground">Applies to {leads}.</p>
        {kind === "create_drafts" ? (
          <>
            <Field label="Template">
              <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className="w-full">
                <option value="">Pick a template…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Send from">
              <Select value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} className="w-full">
                <option value="">First active mailbox</option>
                {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.address}</option>)}
              </Select>
            </Field>
            <p className="text-xs text-muted-foreground">
              One draft per company, to its best contact (decision maker first, then a verified email). {"{{firstName}}"}, {"{{company}}"} and {"{{customLine}}"} are filled in.
              Companies with no usable email, do-not-contact, excluded or a missing field are skipped and counted.
            </p>
            <label className="flex items-center gap-2"><input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} />Also submit each one for approval</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeContacted} onChange={(e) => setIncludeContacted(e.target.checked)} />Include companies already emailed or with an email in progress</label>
          </>
        ) : null}
        {kind === "submit" ? <p>Every draft for these companies goes to the approval queue, after the pre-send checks. Drafts that fail a check stay as drafts and are listed.</p> : null}
        {kind === "tag" ? (
          <div className="flex gap-2">
            <Select value={tagMode} onChange={(e) => setTagMode(e.target.value as "add_tag" | "remove_tag")}>
              <option value="add_tag">Add tag</option>
              <option value="remove_tag">Remove tag</option>
            </Select>
            <Input list="lead-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. q1-push" />
            <datalist id="lead-tags">{tags.map((t) => <option key={t} value={t} />)}</datalist>
          </div>
        ) : null}
        {kind === "set_fit" ? (
          <Field label="Fit score (0–100)"><Input type="number" min={0} max={100} value={fit} onChange={(e) => setFit(e.target.value)} className="w-28" /></Field>
        ) : null}
        {kind === "exclude" ? (
          <>
            <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. builds everything in-house" /></Field>
            <p className="text-xs text-muted-foreground">Excluded companies get no email: their unsent drafts and scheduled emails are cancelled. You can include them again from the lead's panel.</p>
          </>
        ) : null}
        {kind === "export" ? <p>Downloads a CSV with company, contact, email status, stage, dates and tags.</p> : null}
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={kind === "exclude" ? "destructive" : "accent"} loading={busy} disabled={!valid} onClick={go}>
            {kind === "export" ? "Download" : kind === "exclude" ? `Exclude ${leads}` : "Apply"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
