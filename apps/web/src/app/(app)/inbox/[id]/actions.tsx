"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, ErrorText, Input, Select } from "@/components/ui";
import { CLASS_LABEL } from "@/components/shared";
import { api, errMsg } from "@/lib/client";

const EFFECT: Record<string, string> = {
  interested: "Stops the sequence, moves the deal to Replied and adds a follow-up task.",
  not_now: "Stops the sequence and moves the deal to Replied.",
  not_interested: "Stops the sequence and moves the deal to Replied.",
  unsubscribe: "Unsubscribes the contact and cancels everything queued for them.",
  out_of_office: "No effect: the sequence carries on.",
  bounce: "Marks the address bounced and stops the sequence.",
  other: "Stops the sequence and adds a task to read it.",
};

export function ThreadActions({ messageId, classification, classifiedBy, contactId, canReply }: {
  messageId: string; classification: string | null; classifiedBy: string | null; contactId: string | null; canReply: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(classification ?? "other");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader title="Reply" />
      <div className="space-y-3 px-3.5 py-3">
        {classification !== null ? (
          <div className="space-y-1.5">
            <div className="text-[12px] text-zinc-500">Classification{classifiedBy ? ` · set by ${classifiedBy}` : ""}</div>
            <div className="flex gap-2">
              <Select className="flex-1" value={value} onChange={(e) => setValue(e.target.value)}>
                {Object.entries(CLASS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
              <Button variant="outline" disabled={value === classification} loading={busy} onClick={async () => {
                setBusy(true);
                setError("");
                try { await api(`/inbox/${messageId}/classify`, { body: { classification: value } }); router.refresh(); } catch (e) { setError(errMsg(e)); }
                setBusy(false);
              }}>Save</Button>
            </div>
            <p className="text-[12px] text-zinc-500">{EFFECT[value]}</p>
          </div>
        ) : null}
        <ErrorText>{error}</ErrorText>
        {canReply && contactId ? (
          <Link href={`/emails/new?contactId=${contactId}&replyTo=${messageId}`} className="block"><Button variant="accent" className="w-full">Write a reply</Button></Link>
        ) : null}
        <Button variant="ghost" className="w-full" onClick={async () => { await api(`/inbox/${messageId}/read`, { body: { read: false } }); router.push("/inbox"); router.refresh(); }}>Mark unread</Button>
      </div>
    </Card>
  );
}

/** A reply from someone at a known company who isn't a contact yet: link it to one, or add them. */
export function LinkContact({ messageId, from, company }: {
  messageId: string;
  from: string | null;
  company: { id: string; name: string; contacts: { id: string; firstName: string | null; lastName: string | null; email: string | null }[] };
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [contactId, setContactId] = useState(company.contacts[0]?.id ?? "");
  const local = (from ?? "").split("@")[0] ?? "";
  const guess = local.split(/[._-]/).filter(Boolean).map((x) => x[0]!.toUpperCase() + x.slice(1));
  const [firstName, setFirstName] = useState(guess[0] ?? "");
  const [lastName, setLastName] = useState(guess.length > 1 ? guess.slice(1).join(" ") : "");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="space-y-2">
      <div className="font-mono text-[12px] text-zinc-600">{from}</div>
      <Link href={`/companies/${company.id}`} className="block text-zinc-600 hover:underline">{company.name}</Link>
      <p className="text-[12px] text-[#8a4b0b]">Not a contact yet. They write from {company.name}&apos;s domain, so the reply was kept.</p>
      <div className="flex gap-3 text-[12.5px]">
        <label className="flex items-center gap-1.5"><input type="radio" checked={mode === "new"} onChange={() => setMode("new")} />Add as a contact</label>
        {company.contacts.length ? <label className="flex items-center gap-1.5"><input type="radio" checked={mode === "existing"} onChange={() => setMode("existing")} />Existing contact</label> : null}
      </div>
      {mode === "new" ? (
        <div className="grid grid-cols-2 gap-1.5">
          <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First name" />
          <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last name" />
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Job title" className="col-span-2" />
        </div>
      ) : (
        <Select value={contactId} onChange={(e) => setContactId(e.target.value)} className="w-full">
          {company.contacts.map((c) => <option key={c.id} value={c.id}>{[c.firstName, c.lastName].filter(Boolean).join(" ") || c.email}</option>)}
        </Select>
      )}
      <ErrorText>{error}</ErrorText>
      <Button
        size="sm"
        className="w-full"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await api(`/inbox/${messageId}/link`, { body: mode === "new" ? { create: { firstName: firstName || undefined, lastName: lastName || undefined, title: title || undefined } } : { contactId } });
            router.refresh();
          } catch (e) {
            setError(errMsg(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Link to contact
      </Button>
    </div>
  );
}
