"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, Dialog, ErrorText, Field, Input, Select, Textarea } from "@/components/ui";
import { api, errMsg } from "@/lib/client";
import { OUTSOURCING_LABEL, PLATFORM_LABEL, RESEARCH_LABEL } from "@/lib/format";

export function CompanyFields({ form, set, extended = true }: { form: Record<string, string>; set: (k: string, v: string) => void; extended?: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Name *"><Input required value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Domain (optional)"><Input placeholder="agency.co.uk" value={form.domain ?? ""} onChange={(e) => set("domain", e.target.value)} /></Field>
      <Field label="Segment"><Input placeholder="Design agency" value={form.segment ?? ""} onChange={(e) => set("segment", e.target.value)} /></Field>
      <Field label="Country"><Input placeholder="UK" value={form.country ?? ""} onChange={(e) => set("country", e.target.value)} /></Field>
      <Field label="City"><Input value={form.city ?? ""} onChange={(e) => set("city", e.target.value)} /></Field>
      <Field label="Size band"><Input placeholder="2-10" value={form.size ?? ""} onChange={(e) => set("size", e.target.value)} /></Field>
      <Field label="Fit score (0-100)"><Input type="number" min={0} max={100} value={form.fitScore ?? ""} onChange={(e) => set("fitScore", e.target.value)} /></Field>
      <Field label="Source"><Input placeholder="LinkedIn, Clutch…" value={form.source ?? ""} onChange={(e) => set("source", e.target.value)} /></Field>
      <Field label="Tags (comma separated)" className="col-span-2"><Input value={form.tags ?? ""} onChange={(e) => set("tags", e.target.value)} /></Field>
      {extended ? (
        <>
          <div className="col-span-2 border-t border-border pt-3 text-xs font-medium text-muted-foreground">Contact details</div>
          <Field label="Shared inbox"><Input type="email" placeholder="hello@agency.co.uk" value={form.sharedEmail ?? ""} onChange={(e) => set("sharedEmail", e.target.value)} /></Field>
          <Field label="Phone"><Input value={form.phone ?? ""} onChange={(e) => set("phone", e.target.value)} /></Field>
          <Field label="Company LinkedIn URL" className="col-span-2"><Input placeholder="https://www.linkedin.com/company/…" value={form.linkedinUrl ?? ""} onChange={(e) => set("linkedinUrl", e.target.value)} /></Field>
          <div className="col-span-2 border-t border-border pt-3 text-xs font-medium text-muted-foreground">Qualification</div>
          <Field label="Team size"><Input type="number" min={0} value={form.teamSize ?? ""} onChange={(e) => set("teamSize", e.target.value)} /></Field>
          <Field label="Site platform">
            <Select className="w-full" value={form.platform ?? ""} onChange={(e) => set("platform", e.target.value)}>
              <option value="">Not known</option>
              {Object.entries(PLATFORM_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Outsourcing signal">
            <Select className="w-full" value={form.outsourcingSignal || "unknown"} onChange={(e) => set("outsourcingSignal", e.target.value)}>
              {Object.entries(OUTSOURCING_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Competitor">
            <label className="flex h-9 items-center gap-2 text-sm">
              <input type="checkbox" checked={form.isCompetitor === "true"} onChange={(e) => set("isCompetitor", String(e.target.checked))} /> This company competes with us
            </label>
          </Field>
          <Field label="Research status">
            <Select className="w-full" value={form.researchStatus || "not_started"} onChange={(e) => set("researchStatus", e.target.value)}>
              {Object.entries(RESEARCH_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Research date"><Input type="date" value={form.researchedAt ?? ""} onChange={(e) => set("researchedAt", e.target.value)} /></Field>
          <Field label="Custom fields (JSON object)" className="col-span-2">
            <Textarea rows={4} className="font-mono text-[12px]" placeholder={'{ "clutch_rating": 4.8, "uses_hubspot": true }'} value={form.customFields ?? ""} onChange={(e) => set("customFields", e.target.value)} />
          </Field>
        </>
      ) : null}
    </div>
  );
}

/** Form values for editing an existing company. */
export function companyForm(company: Record<string, unknown>) {
  const f: Record<string, string> = {};
  for (const k of ["name", "domain", "segment", "country", "city", "size", "fitScore", "source", "sharedEmail", "phone", "linkedinUrl", "teamSize", "platform", "outsourcingSignal", "researchStatus"]) {
    f[k] = company[k] == null ? "" : String(company[k]);
  }
  f.tags = ((company.tags as string[] | undefined) ?? []).join(", ");
  f.isCompetitor = String(Boolean(company.isCompetitor));
  f.researchedAt = company.researchedAt ? String(company.researchedAt).slice(0, 10) : "";
  const cf = company.customFields as Record<string, unknown> | null | undefined;
  f.customFields = cf && Object.keys(cf).length ? JSON.stringify(cf, null, 2) : "";
  return f;
}

export function companyPayload(form: Record<string, string>) {
  const num = (v?: string) => (v === "" || v === undefined ? null : Number(v));
  let customFields: unknown = undefined;
  if (form.customFields !== undefined) {
    const raw = form.customFields.trim();
    if (!raw) customFields = {};
    else {
      try {
        customFields = JSON.parse(raw);
      } catch {
        throw new Error("Custom fields must be valid JSON, for example {\"key\": \"value\"}");
      }
      if (!customFields || typeof customFields !== "object" || Array.isArray(customFields)) throw new Error("Custom fields must be a JSON object");
    }
  }
  const out: Record<string, unknown> = {
    ...form,
    fitScore: num(form.fitScore),
    tags: (form.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
  };
  if ("teamSize" in form) out.teamSize = num(form.teamSize);
  if ("platform" in form) out.platform = form.platform || null;
  if ("isCompetitor" in form) out.isCompetitor = form.isCompetitor === "true";
  if ("researchedAt" in form) out.researchedAt = form.researchedAt || null;
  if ("outsourcingSignal" in form && !form.outsourcingSignal) delete out.outsourcingSignal;
  if ("researchStatus" in form && !form.researchStatus) delete out.researchStatus;
  if (customFields !== undefined) out.customFields = customFields;
  else delete out.customFields;
  return out;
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
          <CompanyFields form={form} extended={false} set={(k, v) => setForm({ ...form, [k]: v })} />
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
