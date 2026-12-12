import { redirect } from "next/navigation";
import { getContact, getThread } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { EmailWorkspace } from "@/components/email-workspace";
import { composerData } from "../data";

export default async function NewEmail({ searchParams }: { searchParams: Promise<{ contactId?: string; replyTo?: string }> }) {
  const { contactId, replyTo } = await searchParams;
  if (!contactId) redirect("/contacts");
  const { actor, user } = await requirePageActor();
  const [contact, data, thread] = await Promise.all([getContact(actor, contactId), composerData(actor), replyTo ? getThread(actor, replyTo) : null]);
  const original = thread?.messages.find((m) => m.id === replyTo) ?? null;
  return (
    <>
      <PageHeader title={original ? "Reply" : "New email"} description={original ? `Answering “${original.subject}”. Replies skip the recipient-hours rule, but the cap still applies.` : undefined} />
      <EmailWorkspace
        me={{ role: user.role, email: user.email }}
        contact={JSON.parse(JSON.stringify({ id: contact.id, firstName: contact.firstName, lastName: contact.lastName, email: contact.email, company: contact.company ? { name: contact.company.name } : null, unsubscribed: contact.unsubscribed, emailStatus: contact.emailStatus }))}
        {...data}
        draft={null}
        replyTo={original ? { id: original.id, subject: original.subject, mailboxId: original.mailbox?.id ?? null, from: original.from, text: original.text } : null}
      />
    </>
  );
}
