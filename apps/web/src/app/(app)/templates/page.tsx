import { fmtDate } from "@/lib/format";
import Link from "next/link";
import { listTemplates } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Badge, Card, Empty, PageHeader, Table } from "@/components/ui";

import { NewTemplate } from "./new";

export default async function TemplatesPage() {
  const { actor } = await requirePageActor();
  const templates = await listTemplates(actor);
  return (
    <>
      <PageHeader title="Templates & snippets" description="Reusable emails and paragraphs. Every edit makes a new version." actions={<NewTemplate />} />
      <Card>
        {templates.length === 0 ? <Empty>No templates yet.</Empty> : (
          <Table>
            <thead><tr><th>Name</th><th>Kind</th><th>Subject</th><th>Version</th><th>Updated</th></tr></thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id}>
                  <td><Link className="font-medium hover:underline" href={`/templates/${t.id}`}>{t.name}</Link></td>
                  <td><Badge tone={t.kind === "snippet" ? "blue" : "default"}>{t.kind}</Badge></td>
                  <td className="max-w-80 truncate">{t.subject}</td>
                  <td>v{t.version}</td>
                  <td className="text-xs text-muted-foreground">{fmtDate(t.updatedAt, true)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
