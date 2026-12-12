import { approvalQueue, getSettings, listApprovals } from "@crm/core";
import { requireAdminPage } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { Queue } from "./queue";

export default async function ApprovalsPage() {
  const { actor } = await requireAdminPage();
  const [emails, all, settings] = await Promise.all([approvalQueue(actor), listApprovals(actor, "pending"), getSettings()]);
  const other = all.filter((a) => a.action !== "send_email");
  return (
    <>
      <PageHeader title="Approval queue" description="Nothing is sent, enrolled or deleted for Claude or your team until you approve it here." />
      <Queue emails={JSON.parse(JSON.stringify(emails))} other={JSON.parse(JSON.stringify(other))} followUpsDefault={settings.followUpsByDefault === "true"} />
    </>
  );
}
