import { scheduleOverview } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { ScheduleView } from "./view";

export default async function SchedulePage() {
  const { actor, user } = await requirePageActor();
  const data = await scheduleOverview(actor, { days: 14 });
  return (
    <>
      <PageHeader
        title="Schedule"
        description={`What goes out over the next 14 days. Times shown in ${data.timezone}; each email also shows the recipient's local time.`}
      />
      <ScheduleView data={JSON.parse(JSON.stringify(data))} isAdmin={user.role === "admin"} />
    </>
  );
}
