import { pipeline } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { Board } from "./board";

export default async function PipelinePage() {
  const { actor } = await requirePageActor();
  const cols = await pipeline(actor);
  return (
    <>
      <PageHeader title="Pipeline" description="Deals move on their own when an email is sent, a reply comes in or research is done. Drag to move one yourself. Every move is logged." />
      <Board initial={JSON.parse(JSON.stringify(cols))} />
    </>
  );
}
