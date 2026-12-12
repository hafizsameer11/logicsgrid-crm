"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, ErrorText, Select } from "@/components/ui";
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
