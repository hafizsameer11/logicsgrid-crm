"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, ErrorText, Field, Input, Select, Textarea, cn } from "@/components/ui";
import { RichEditor, hasCustomHtml, STRIP_WARNING, type RichEditorHandle } from "@/components/rich-editor";
import { api, errMsg, fmtDate } from "@/lib/client";

type T = { id: string; name: string; kind: string; subject: string; bodyHtml: string; mode: "rich" | "plain"; version: number; versions: { id: string; version: number; subject: string; bodyHtml: string; createdAt: string }[] };

export function TemplateEditor({ template, mergeFields }: { template: T; mergeFields: { key: string; label: string }[] }) {
  const router = useRouter();
  const ref = useRef<RichEditorHandle>(null);
  const [name, setName] = useState(template.name);
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.bodyHtml);
  const [mode, setMode] = useState(template.mode);
  const [htmlView, setHtmlView] = useState(template.mode === "rich" && hasCustomHtml(template.bodyHtml));
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const insert = (tok: string) => {
    if (mode === "rich" && !htmlView) ref.current?.insertText(tok);
    else setBody(body + tok);
  };
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Card className="space-y-3 p-4 lg:col-span-2">
        <ErrorText>{error}</ErrorText>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {template.kind === "email" ? <Field label="Subject"><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field> : null}
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md bg-zinc-100 p-0.5 text-xs">
            {(["plain", "rich", "html"] as const).map((v) => {
              const on = v === "plain" ? mode === "plain" : v === "html" ? mode === "rich" && htmlView : mode === "rich" && !htmlView;
              return (
                <button key={v} onClick={() => {
                  if (on) return;
                  if (v !== "html" && mode === "rich" && hasCustomHtml(body) && !confirm(STRIP_WARNING)) return;
                  setMode(v === "plain" ? "plain" : "rich");
                  setHtmlView(v === "html");
                }} className={cn("rounded px-2.5 py-1", on ? "bg-white font-medium shadow-sm" : "text-muted-foreground")}>{v === "plain" ? "Plain text" : v === "rich" ? "Rich text" : "HTML"}</button>
              );
            })}
          </div>
          <Select className="h-8 text-xs" value="" onChange={(e) => e.target.value && insert(e.target.value)}>
            <option value="">Insert merge field…</option>
            {mergeFields.map((f) => <option key={f.key} value={f.key === "first_name" ? "{{first_name|there}}" : `{{${f.key}}}`}>{f.label}</option>)}
          </Select>
        </div>
        {mode === "rich" && !htmlView ? <RichEditor ref={ref} value={body} onChange={setBody} /> : <Textarea rows={14} className="font-mono text-[13px]" value={body} onChange={(e) => setBody(e.target.value)} />}
        <div className="flex items-center gap-2">
          <Button onClick={async () => {
            setError("");
            try {
              await api(`/templates/${template.id}`, { method: "PATCH", body: { name, subject, bodyHtml: body, mode } });
              setMsg("Saved.");
              router.refresh();
            } catch (e) { setError(errMsg(e)); }
          }}>Save</Button>
          <span className="text-sm text-green-700">{msg}</span>
          <Button variant="ghost" className="ml-auto text-red-600" onClick={async () => {
            if (!confirm("Delete this template? Drafts made from it keep their text.")) return;
            await api(`/templates/${template.id}`, { method: "DELETE" });
            router.push("/templates");
          }}>Delete</Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Versions" />
        <ol className="divide-y divide-border text-sm">
          {template.versions.map((v) => (
            <li key={v.id} className="flex items-center justify-between px-4 py-2">
              <span>v{v.version} <span className="text-xs text-muted-foreground">{fmtDate(v.createdAt, true)}</span></span>
              <button className="text-xs text-primary hover:underline" onClick={() => { setSubject(v.subject); setBody(v.bodyHtml); setMsg(`Loaded v${v.version}; save to restore it.`); }}>load</button>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
