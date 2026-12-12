import { contactName } from "@/lib/format";
import Link from "next/link";
import { listTasks } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, Empty, PageHeader } from "@/components/ui";
import { TaskItem } from "@/components/shared";

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  const { actor } = await requirePageActor();
  const tasks = await listTasks(actor, { done: show === "all" ? undefined : false });
  return (
    <>
      <PageHeader
        title="Tasks"
        description="Follow-ups across every contact, company and deal."
        actions={<Link className="text-sm text-primary hover:underline" href={show === "all" ? "/tasks" : "/tasks?show=all"}>{show === "all" ? "Hide done" : "Show done"}</Link>}
      />
      <Card>
        {tasks.length === 0 ? <Empty>No open tasks. Add them from a contact, company or deal.</Empty> : null}
        <ul className="divide-y divide-border">
          {tasks.map((t) => (
            <TaskItem
              key={t.id}
              task={t}
              context={
                t.contact ? <Link className="hover:underline" href={`/contacts/${t.contact.id}`}>{contactName(t.contact)}</Link>
                : t.company ? <Link className="hover:underline" href={`/companies/${t.company.id}`}>{t.company.name}</Link>
                : t.deal ? <span>{t.deal.title}</span> : null
              }
            />
          ))}
        </ul>
      </Card>
    </>
  );
}
