import { getTemplate, MERGE_FIELDS } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { TemplateEditor } from "./editor";

export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requirePageActor();
  const t = await getTemplate(actor, id);
  return (
    <>
      <PageHeader title={t.name} description={`${t.kind} · v${t.version}`} />
      <TemplateEditor template={JSON.parse(JSON.stringify(t))} mergeFields={MERGE_FIELDS.map((f) => ({ key: f.key, label: f.label }))} />
    </>
  );
}
