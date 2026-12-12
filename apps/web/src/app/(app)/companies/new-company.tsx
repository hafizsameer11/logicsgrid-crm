"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, Dialog, ErrorText, Field, Input } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

export function CompanyFields({ form, set }: { form: Record<string, string>; set: (k: string, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Name *"><Input required value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Domain *"><Input required placeholder="agency.co.uk" value={form.domain ?? ""} onChange={(e) => set("domain", e.target.value)} /></Field>
      <Field label="Segment"><Input placeholder="Design agency" value={form.segment ?? ""} onChange={(e) => set("segment", e.target.value)} /></Field>
      <Field label="Country"><Input placeholder="UK" value={form.country ?? ""} onChange={(e) => set("country", e.target.value)} /></Field>
      <Field label="City"><Input value={form.city ?? ""} onChange={(e) => set("city", e.target.value)} /></Field>
      <Field label="Size"><Input placeholder="2-10" value={form.size ?? ""} onChange={(e) => set("size", e.target.value)} /></Field>
      <Field label="Fit score (0-100)"><Input type="number" min={0} max={100} value={form.fitScore ?? ""} onChange={(e) => set("fitScore", e.target.value)} /></Field>
      <Field label="Source"><Input placeholder="LinkedIn, Clutch…" value={form.source ?? ""} onChange={(e) => set("source", e.target.value)} /></Field>
      <Field label="Tags (comma separated)" className="col-span-2"><Input value={form.tags ?? ""} onChange={(e) => set("tags", e.target.value)} /></Field>
    </div>
  );
}

export function companyPayload(form: Record<string, string>) {
  return {
    ...form,
    fitScore: form.fitScore === "" || form.fitScore === undefined ? null : Number(form.fitScore),
    tags: (form.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
  };
}

export function NewCompanyButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [contact, setContact] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New company</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New company" wide>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const hasContact = contact.email || contact.firstName;
              const r = await api<{ company: { id: string } }>("/leads", { body: { company: companyPayload(form), contact: hasContact ? contact : undefined } });
              setOpen(false);
              router.push(`/companies/${r.company.id}`);
            } catch (err) {
              setError(errMsg(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <ErrorText>{error}</ErrorText>
          <CompanyFields form={form} set={(k, v) => setForm({ ...form, [k]: v })} />
          <div className="border-t border-border pt-3 text-xs font-medium text-muted-foreground">Main contact (optional)</div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="First name"><Input value={contact.firstName ?? ""} onChange={(e) => setContact({ ...contact, firstName: e.target.value })} /></Field>
            <Field label="Last name"><Input value={contact.lastName ?? ""} onChange={(e) => setContact({ ...contact, lastName: e.target.value })} /></Field>
            <Field label="Title"><Input value={contact.title ?? ""} onChange={(e) => setContact({ ...contact, title: e.target.value })} /></Field>
            <Field label="Email"><Input type="email" value={contact.email ?? ""} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></Field>
          </div>
          <p className="text-xs text-muted-foreground">A deal is added to the pipeline in the New stage.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy}>Create</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
