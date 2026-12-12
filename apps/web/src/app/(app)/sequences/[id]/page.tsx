import { notFound } from "next/navigation";
import { getSequence, listMailboxes, MERGE_FIELDS } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { SequenceEditor } from "../editor";

export default async function SequencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, user } = await requirePageActor();
  const mailboxes = await listMailboxes(actor);
  const seq = id === "new" ? null : await getSequence(actor, id).catch(() => null);
  if (id !== "new" && !seq) notFound();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j = (v: unknown): any => JSON.parse(JSON.stringify(v));
  return (
    <SequenceEditor
      sequence={j(seq)}
      mailboxes={j(mailboxes.filter((m) => m.active).map((m) => ({ id: m.id, address: m.address })))}
      mergeFields={MERGE_FIELDS.map((f) => f.key)}
      isAdmin={user.role === "admin"}
    />
  );
}
