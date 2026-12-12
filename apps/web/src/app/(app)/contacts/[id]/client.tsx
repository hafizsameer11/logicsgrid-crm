"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MailCheck, Pencil, Trash2 } from "lucide-react";
import { Button, Dialog, ErrorText } from "@/components/ui";
import { api, errMsg } from "@/lib/client";
import { ContactFields, contactPayload } from "../../companies/[id]/client";

type Contact = Record<string, unknown> & { id: string; unsubscribed: boolean };

export function ContactActions({ contact, isAdmin }: { contact: Contact; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unsub, setUnsub] = useState(contact.unsubscribed);
  const [form, setForm] = useState<Record<string, string>>(() => {
    const f: Record<string, string> = {};
    for (const k of ["firstName", "lastName", "title", "email", "emailStatus", "emailSource", "phone", "city", "linkedinUrl", "linkedinStatus", "timezone", "customLine"]) f[k] = contact[k] == null ? "" : String(contact[k]);
    f.isDecisionMaker = String(Boolean(contact.isDecisionMaker));
    f.isPrimary = String(Boolean(contact.isPrimary));
    return f;
  });
  const [error, setError] = useState("");
  const [verifying, setVerifying] = useState(false);
  return (
    <>
      {contact.email ? (
        <Button
          variant="outline"
          loading={verifying}
          onClick={async () => {
            setVerifying(true);
            try {
              const r = await api<{ emailStatus: string; result: string }>(`/contacts/${contact.id}/verify`, { body: {} });
              alert(`Result: ${r.emailStatus} (${r.result})`);
              router.refresh();
            } catch (e) {
              alert(errMsg(e));
            } finally {
              setVerifying(false);
            }
          }}
        >
          <MailCheck className="h-4 w-4" /> Verify email
        </Button>
      ) : null}
      <Button variant="outline" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" /> Edit</Button>
      <Button
        variant="outline"
        onClick={async () => {
          if (!confirm(isAdmin ? "Delete this contact? (soft delete)" : "Request deletion? An admin must approve it.")) return;
          try {
            const r = await api<{ pendingApproval: boolean }>(`/contacts/${contact.id}`, { method: "DELETE" });
            if (r.pendingApproval) alert("Deletion requested for admin approval.");
            else router.push("/contacts");
          } catch (e) {
            alert(errMsg(e));
          }
        }}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Edit contact" wide>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await api(`/contacts/${contact.id}`, { method: "PATCH", body: { ...contactPayload(form), unsubscribed: unsub } });
              setOpen(false);
              router.refresh();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <ErrorText>{error}</ErrorText>
          <ContactFields form={form} set={(k, v) => setForm({ ...form, [k]: v })} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={unsub} onChange={(e) => setUnsub(e.target.checked)} /> Unsubscribed (blocks all email to this contact)
          </label>
          <div className="flex justify-end"><Button>Save</Button></div>
        </form>
      </Dialog>
    </>
  );
}
