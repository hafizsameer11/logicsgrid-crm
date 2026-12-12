"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button, Card, CardHeader, Dialog, Empty, ErrorText, Field, Input, Select } from "@/components/ui";
import { STAGE_LABEL } from "@/components/shared";
import { api, errMsg, fmtDate } from "@/lib/client";
import { CompanyFields, companyForm, companyPayload } from "../new-company";
import { EMAIL_SOURCE_LABEL } from "@/lib/format";

type Company = Record<string, unknown> & { id: string; name: string; tags: string[] };

export function CompanyActions({ company, isAdmin }: { company: Company; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string>>(() => companyForm(company));
  const [error, setError] = useState("");
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" /> Edit</Button>
      <Button
        variant="outline"
        onClick={async () => {
          if (!confirm(isAdmin ? `Delete ${company.name}? It's a soft delete and can be restored from the database.` : `Request deletion of ${company.name}? An admin must approve it.`)) return;
          try {
            const r = await api<{ pendingApproval: boolean }>(`/companies/${company.id}`, { method: "DELETE" });
            if (r.pendingApproval) alert("Deletion requested. An admin will review it.");
            else router.push("/companies");
          } catch (e) {
            alert(errMsg(e));
          }
        }}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Edit company" wide>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await api(`/companies/${company.id}`, { method: "PATCH", body: companyPayload(form) });
              setOpen(false);
              router.refresh();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <ErrorText>{error}</ErrorText>
          <CompanyFields form={form} set={(k, v) => setForm({ ...form, [k]: v })} />
          <div className="flex justify-end"><Button>Save</Button></div>
        </form>
      </Dialog>
    </>
  );
}

export function ContactFields({ form, set }: { form: Record<string, string>; set: (k: string, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="First name"><Input value={form.firstName ?? ""} onChange={(e) => set("firstName", e.target.value)} /></Field>
      <Field label="Last name"><Input value={form.lastName ?? ""} onChange={(e) => set("lastName", e.target.value)} /></Field>
      <Field label="Title"><Input value={form.title ?? ""} onChange={(e) => set("title", e.target.value)} /></Field>
      <Field label="Email"><Input type="email" value={form.email ?? ""} onChange={(e) => set("email", e.target.value)} /></Field>
      <Field label="Email status">
        <Select className="w-full" value={form.emailStatus ?? "unverified"} onChange={(e) => set("emailStatus", e.target.value)}>
          {["unverified", "valid", "risky", "invalid", "bounced"].map((s) => <option key={s}>{s}</option>)}
        </Select>
      </Field>
      <Field label="Where the email came from">
        <Select className="w-full" value={form.emailSource ?? ""} onChange={(e) => set("emailSource", e.target.value)}>
          <option value="">Not recorded</option>
          {Object.entries(EMAIL_SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Field>
      <Field label="Phone"><Input value={form.phone ?? ""} onChange={(e) => set("phone", e.target.value)} /></Field>
      <div className="col-span-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.isDecisionMaker === "true"} onChange={(e) => set("isDecisionMaker", String(e.target.checked))} /> Decision-maker</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.isPrimary === "true"} onChange={(e) => set("isPrimary", String(e.target.checked))} /> Primary contact for the company</label>
      </div>
      <Field label="City"><Input value={form.city ?? ""} onChange={(e) => set("city", e.target.value)} /></Field>
      <Field label="LinkedIn URL"><Input value={form.linkedinUrl ?? ""} onChange={(e) => set("linkedinUrl", e.target.value)} /></Field>
      <Field label="LinkedIn status">
        <Select className="w-full" value={form.linkedinStatus ?? ""} onChange={(e) => set("linkedinStatus", e.target.value)}>
          <option value="">Not connected</option>
          <option value="requested">Request sent</option>
          <option value="connected">Connected</option>
          <option value="messaged">Messaged</option>
        </Select>
      </Field>
      <Field label="Timezone (e.g. Europe/London)"><Input value={form.timezone ?? ""} onChange={(e) => set("timezone", e.target.value)} /></Field>
      <Field label="Custom line ({{custom_line}})" className="col-span-2"><Input value={form.customLine ?? ""} onChange={(e) => set("customLine", e.target.value)} placeholder="Loved your rebrand for Acme…" /></Field>
    </div>
  );
}

/** Turn the string form into the API body (checkboxes to booleans, empty selects to null). */
export function contactPayload(form: Record<string, string>) {
  const out: Record<string, unknown> = { ...form };
  for (const k of ["isDecisionMaker", "isPrimary"]) if (k in form) out[k] = form[k] === "true";
  if ("emailSource" in form) out.emailSource = form.emailSource || null;
  if ("emailStatus" in form && !form.emailStatus) delete out.emailStatus;
  return out;
}

export function AddContactButton({ companyId }: { companyId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Add contact</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add contact" wide>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await api("/contacts", { body: { ...contactPayload(form), companyId } });
              setOpen(false);
              setForm({});
              router.refresh();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <ErrorText>{error}</ErrorText>
          <ContactFields form={form} set={(k, v) => setForm({ ...form, [k]: v })} />
          <div className="flex justify-end"><Button>Add</Button></div>
        </form>
      </Dialog>
    </>
  );
}

type Deal = { id: string; title: string; stage: string; value: number | null; currency: string; nextStep: string | null; nextStepDate: string | null };

export function DealsPanel({ companyId, deals }: { companyId: string; deals: Deal[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<Partial<Deal> | null>(null);
  const [error, setError] = useState("");
  return (
    <Card>
      <CardHeader title="Deals" action={<Button size="sm" variant="outline" onClick={() => setEditing({ title: "", stage: "new" })}><Plus className="h-3.5 w-3.5" /> Add deal</Button>} />
      {deals.length === 0 ? <Empty>No deals.</Empty> : null}
      <ul className="divide-y divide-border">
        {deals.map((d) => (
          <li key={d.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <div className="flex-1">
              <button className="font-medium hover:underline" onClick={() => setEditing(d)}>{d.title}</button>
              <div className="text-xs text-muted-foreground">
                {d.value ? `${d.currency} ${d.value.toLocaleString()} · ` : ""}{d.nextStep ?? "No next step"}{d.nextStepDate ? ` · ${fmtDate(d.nextStepDate)}` : ""}
              </div>
            </div>
            <Select
              value={d.stage}
              onChange={async (e) => {
                await api(`/deals/${d.id}/stage`, { body: { stage: e.target.value } });
                router.refresh();
              }}
            >
              {Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </li>
        ))}
      </ul>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? "Edit deal" : "New deal"}>
        {editing ? (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              const body = {
                title: editing.title,
                stage: editing.stage,
                value: editing.value === null || editing.value === undefined || (editing.value as unknown) === "" ? null : Number(editing.value),
                currency: editing.currency || "GBP",
                nextStep: editing.nextStep || null,
                nextStepDate: editing.nextStepDate ? String(editing.nextStepDate).slice(0, 10) : null,
              };
              try {
                if (editing.id) await api(`/deals/${editing.id}`, { method: "PATCH", body });
                else await api("/deals", { body: { ...body, companyId } });
                setEditing(null);
                router.refresh();
              } catch (err) {
                setError(errMsg(err));
              }
            }}
          >
            <ErrorText>{error}</ErrorText>
            <Field label="Title"><Input required value={editing.title ?? ""} onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Value"><Input type="number" value={editing.value ?? ""} onChange={(e) => setEditing({ ...editing, value: e.target.value as unknown as number })} /></Field>
              <Field label="Currency">
                <Select className="w-full" value={editing.currency ?? "GBP"} onChange={(e) => setEditing({ ...editing, currency: e.target.value })}>
                  {["GBP", "USD", "AUD", "NZD", "EUR"].map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Stage">
                <Select className="w-full" value={editing.stage ?? "new"} onChange={(e) => setEditing({ ...editing, stage: e.target.value })}>
                  {Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Next step"><Input value={editing.nextStep ?? ""} onChange={(e) => setEditing({ ...editing, nextStep: e.target.value })} /></Field>
            <Field label="Next step date"><Input type="date" value={editing.nextStepDate ? String(editing.nextStepDate).slice(0, 10) : ""} onChange={(e) => setEditing({ ...editing, nextStepDate: e.target.value })} /></Field>
            <div className="flex justify-between">
              {editing.id ? (
                <Button type="button" variant="ghost" onClick={async () => {
                  if (!confirm("Delete this deal?")) return;
                  const r = await api<{ pendingApproval: boolean }>(`/deals/${editing.id}`, { method: "DELETE" });
                  if (r.pendingApproval) alert("Deletion requested for admin approval.");
                  setEditing(null);
                  router.refresh();
                }}><Trash2 className="h-4 w-4" /> Delete</Button>
              ) : <span />}
              <Button>Save</Button>
            </div>
          </form>
        ) : null}
      </Dialog>
    </Card>
  );
}
