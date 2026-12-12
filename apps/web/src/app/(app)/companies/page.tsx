import Link from "next/link";
import { distinctValues, listCompanies } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, Empty, PageHeader, Table } from "@/components/ui";
import { FilterBar, Pager, StageBadge } from "@/components/shared";
import { NewCompanyButton } from "./new-company";

type SP = Record<string, string | undefined>;

export default async function Companies({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { actor } = await requirePageActor();
  const limit = 50;
  const offset = Number(sp.offset ?? 0) || 0;
  const [data, facets] = await Promise.all([
    listCompanies(actor, { q: sp.q, segment: sp.segment, country: sp.country, stage: (sp.stage || undefined) as never, minFit: sp.minFit && sp.minFit !== "none" ? Number(sp.minFit) : undefined, unscored: sp.minFit === "none" || undefined, emailStatus: (sp.emailStatus || undefined) as never, limit, offset }),
    distinctValues(actor),
  ]);
  return (
    <>
      <PageHeader title="Companies" description="Agencies you're prospecting, deduped by domain." actions={<NewCompanyButton />} />
      <FilterBar facets={facets} values={sp} />
      <Card>
        {data.items.length === 0 ? (
          <Empty>No companies match. <Link className="text-primary hover:underline" href="/import">Import a CSV</Link> or add one.</Empty>
        ) : (
          <Table>
            <thead>
              <tr><th>Company</th><th>Segment</th><th>Country</th><th>Fit</th><th>Stage</th><th>Contacts</th><th>Source</th></tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} className="hover:bg-zinc-50">
                  <td>
                    <Link href={`/companies/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                    <div className="text-xs text-muted-foreground">{c.domain}</div>
                  </td>
                  <td>{c.segment}</td>
                  <td>{c.country}</td>
                  <td className="tabular-nums">{c.fitScore ?? "–"}</td>
                  <td>{c.deals[0] ? <StageBadge stage={c.deals[0].stage} /> : <span className="text-xs text-muted-foreground">no deal</span>}</td>
                  <td className="tabular-nums">{c._count.contacts}</td>
                  <td className="text-xs text-muted-foreground">{c.source}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pager total={data.total} limit={limit} offset={offset} params={sp} />
      </Card>
    </>
  );
}
