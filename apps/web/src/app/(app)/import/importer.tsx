"use client";
import { useMemo, useState } from "react";
import Papa from "papaparse";
import Link from "next/link";
import { Button, Card, CardHeader, ErrorText, Field, Input, Select, Table } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

const TARGETS = [
  { key: "companyName", label: "Company name", guess: ["company", "company name", "agency", "agency name", "organisation", "organization", "business"] },
  { key: "domain", label: "Domain", guess: ["domain", "company domain"] },
  { key: "website", label: "Website", guess: ["website", "url", "site", "web"] },
  { key: "segment", label: "Segment", guess: ["segment", "category", "type", "industry", "niche"] },
  { key: "country", label: "Country", guess: ["country", "region"] },
  { key: "city", label: "City", guess: ["city", "location", "town"] },
  { key: "size", label: "Size band", guess: ["size", "size band", "employee range"] },
  { key: "teamSize", label: "Team size (number)", guess: ["team size", "employees", "headcount", "number of employees", "# employees"] },
  { key: "companyPhone", label: "Company phone", guess: ["company phone", "phone number", "office phone", "main phone"] },
  { key: "sharedEmail", label: "Shared inbox", guess: ["shared inbox", "general email", "info email", "company email", "generic email"] },
  { key: "companyLinkedinUrl", label: "Company LinkedIn URL", guess: ["company linkedin", "company linkedin url", "linkedin company"] },
  { key: "platform", label: "Site platform", guess: ["platform", "cms", "site platform", "built with"] },
  { key: "outsourcingSignal", label: "Outsourcing signal", guess: ["outsourcing", "outsourcing signal", "outsources"] },
  { key: "competitor", label: "Competitor (yes/no)", guess: ["competitor", "is competitor"] },
  { key: "fitScore", label: "Fit score", guess: ["fit", "fit score", "score"] },
  { key: "tags", label: "Tags", guess: ["tags", "labels"] },
  { key: "fullName", label: "Contact full name", guess: ["name", "full name", "founder", "founder name", "contact", "contact name", "owner"] },
  { key: "firstName", label: "Contact first name", guess: ["first name", "firstname", "first"] },
  { key: "lastName", label: "Contact last name", guess: ["last name", "lastname", "surname", "last"] },
  { key: "title", label: "Contact title", guess: ["title", "job title", "role", "position"] },
  { key: "email", label: "Contact email", guess: ["email", "email address", "founder email", "contact email", "e-mail"] },
  { key: "linkedinUrl", label: "Contact LinkedIn URL", guess: ["linkedin", "linkedin url", "linkedin profile", "person linkedin url"] },
  { key: "phone", label: "Contact phone", guess: ["phone", "mobile", "direct phone", "contact phone"] },
  { key: "emailSource", label: "Email source", guess: ["email source", "source of email"] },
  { key: "decisionMaker", label: "Decision-maker (yes/no)", guess: ["decision maker", "decision-maker", "dm"] },
  { key: "customLine", label: "Custom line", guess: ["custom line", "personalisation", "personalization", "icebreaker", "first line"] },
] as const;

type Result = { companiesCreated: number; companiesMatched: number; contactsCreated: number; contactsSkipped: number; errors: { row: number; message: string }[] };

export function Importer() {
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<Result | null>(null);

  function onFile(f: File) {
    setError("");
    setResult(null);
    setFileName(f.name);
    Papa.parse<Record<string, string>>(f, {
      header: true,
      skipEmptyLines: "greedy",
      transformHeader: (h) => h.trim(),
      complete: (res) => {
        const hs = (res.meta.fields ?? []).filter(Boolean);
        setHeaders(hs);
        setRows(res.data);
        const m: Record<string, string> = {};
        for (const t of TARGETS) {
          const hit = hs.find((h) => (t.guess as readonly string[]).includes(h.toLowerCase()));
          if (hit && !Object.values(m).includes(hit)) m[t.key] = hit;
        }
        setMap(m);
        setSource(f.name.replace(/\.csv$/i, ""));
      },
      error: (e) => setError(e.message),
    });
  }

  const mapped = useMemo(
    () => rows.map((r) => Object.fromEntries(Object.entries(map).filter(([, h]) => h).map(([k, h]) => [k, (r[h] ?? "").trim()]))),
    [rows, map],
  );
  // a company name alone is enough: leads without a website are fine
  const canImport = rows.length > 0 && (map.companyName || map.domain || map.website || map.email);

  async function run() {
    setBusy(true);
    setError("");
    setProgress(0);
    const total: Result = { companiesCreated: 0, companiesMatched: 0, contactsCreated: 0, contactsSkipped: 0, errors: [] };
    try {
      for (let i = 0; i < mapped.length; i += 500) {
        const chunk = mapped.slice(i, i + 500);
        const r = await api<Result>("/leads/import", { body: { rows: chunk, source: source || undefined } });
        total.companiesCreated += r.companiesCreated;
        total.companiesMatched += r.companiesMatched;
        total.contactsCreated += r.contactsCreated;
        total.contactsSkipped += r.contactsSkipped;
        total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i })));
        setProgress(Math.min(mapped.length, i + 500));
      }
      setResult(total);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card className="p-4">
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        {fileName ? <p className="mt-2 text-sm text-muted-foreground">{fileName}: {rows.length} rows, {headers.length} columns</p> : null}
      </Card>
      <ErrorText>{error}</ErrorText>

      {headers.length ? (
        <Card>
          <CardHeader title="1. Map columns" />
          <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
            {TARGETS.map((t) => (
              <Field key={t.key} label={t.label}>
                <Select className="w-full" value={map[t.key] ?? ""} onChange={(e) => setMap({ ...map, [t.key]: e.target.value })}>
                  <option value="">(skip)</option>
                  {headers.map((h) => <option key={h}>{h}</option>)}
                </Select>
              </Field>
            ))}
            <Field label="Source label"><Input value={source} onChange={(e) => setSource(e.target.value)} /></Field>
          </div>
          {!canImport ? <p className="px-4 pb-4 text-sm text-amber-700">Map at least a Company name, Domain, Website or Contact email column.</p> : null}
        </Card>
      ) : null}

      {mapped.length ? (
        <Card>
          <CardHeader title={`2. Preview (first 5 of ${mapped.length})`} />
          <Table>
            <thead><tr>{Object.keys(map).filter((k) => map[k]).map((k) => <th key={k}>{TARGETS.find((t) => t.key === k)?.label}</th>)}</tr></thead>
            <tbody>
              {mapped.slice(0, 5).map((r, i) => (
                <tr key={i}>{Object.keys(map).filter((k) => map[k]).map((k) => <td key={k} className="max-w-48 truncate">{r[k]}</td>)}</tr>
              ))}
            </tbody>
          </Table>
          <div className="flex items-center justify-end gap-3 p-4">
            {busy ? <span className="text-sm text-muted-foreground">{progress} / {mapped.length}</span> : null}
            <Button onClick={run} loading={busy} disabled={!canImport}>Import {mapped.length} rows</Button>
          </div>
        </Card>
      ) : null}

      {result ? (
        <Card className="p-4 text-sm">
          <h3 className="mb-2 font-semibold">Import finished</h3>
          <ul className="space-y-1">
            <li>{result.companiesCreated} new companies (each added to the pipeline as New)</li>
            <li>{result.companiesMatched} rows matched an existing company (by domain, or by name when there was no website)</li>
            <li>{result.contactsCreated} new contacts, {result.contactsSkipped} skipped as duplicate emails</li>
            <li className={result.errors.length ? "text-red-600" : ""}>{result.errors.length} rows with errors</li>
          </ul>
          {result.errors.length ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs">Show errors</summary>
              <ul className="mt-1 max-h-60 overflow-auto text-xs">{result.errors.map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul>
            </details>
          ) : null}
          <Link href="/companies" className="mt-3 inline-block text-primary hover:underline">Go to companies</Link>
        </Card>
      ) : null}
    </div>
  );
}
