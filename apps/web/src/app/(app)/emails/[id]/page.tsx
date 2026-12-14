import { getDraft } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { EmailWorkspace } from "@/components/email-workspace";
import { composerData } from "../data";

export default async function EmailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, user } = await requirePageActor();
  const [d, data] = await Promise.all([getDraft(actor, id), composerData(actor)]);
  const c = d.contact;
  return (
    <>
      <PageHeader title={d.status === "pending_approval" && user.role === "admin" ? "Review email" : "Email"} />
      <EmailWorkspace
        me={{ role: user.role, email: user.email }}
        contact={{ id: c.id, firstName: c.firstName, lastName: c.lastName, email: c.email, company: c.company ? { name: c.company.name } : null, unsubscribed: c.unsubscribed, emailStatus: c.emailStatus }}
        {...data}
        draft={JSON.parse(JSON.stringify({
          id: d.id, subject: d.subject, bodyHtml: d.bodyHtml, mode: d.mode, isCold: d.isCold, mailboxId: d.mailboxId, templateId: d.templateId,
          status: d.status, authorType: d.authorType, authorName: d.authorName, rejectionComment: d.rejectionComment, scheduledAt: d.scheduledAt, sentAt: d.sentAt,
          isMine: d.authorType === "user" && d.authorId === user.id, versions: d.versions,
          firstColdEmail: d.isCold && !d.enrollmentId && !d.inReplyToId,
        }))}
      />
    </>
  );
}
