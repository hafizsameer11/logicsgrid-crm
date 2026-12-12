import { contactName } from "@/lib/format";
import Link from "next/link";
import { distinctValues, listContacts } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { Card, Empty, PageHeader, Table } from "@/components/ui";
import { EmailStatusBadge, FilterBar, Pager } from "@/components/shared";

type SP = Record<string, string | undefined>;

export default async function Contacts({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { actor } = await requirePageActor();
  const limit = 50;
  const offset = Number(sp.offset ?? 0) || 0;
  const [data, facets] = await Promise.all([
    listContacts(actor, { q: sp.q, segment: sp.segment, country: sp.country, stage: (sp.stage || undefined) as never, minFit: sp.minFit && sp.minFit !== "none" ? Number(sp.minFit) : undefined, unscored: sp.minFit === "none" || undefined, emailStatus: (sp.emailStatus || undefined) as never, limit, offset }),
    distinctValues(actor),
  ]);
  return (
    <>
      <PageHeader title="Contacts" description="Founders and decision makers at your target agencies." />
      <FilterBar facets={facets} values={sp} />
      <Card>
        {data.items.length === 0 ? <Empty>No contacts match.</Empty> : (
          <Table>
            <thead><tr><th>Name</th><th>Company</th><th>Title</th><th>Email</th><th>Status</th><th>Country</th></tr></thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} className="hover:bg-zinc-50">
                  <td>
                    <Link href={`/contacts/${c.id}`} className="font-medium hover:underline">{contactName(c)}</Link>
                    {c.unsubscribed ? <span className="ml-1 text-xs text-red-600">unsubscribed</span> : null}
                  </td>
                  <td>{c.company ? <Link className="hover:underline" href={`/companies/${c.company.id}`}>{c.company.name}</Link> : "–"}</td>
                  <td>{c.title}</td>
                  <td>{c.email}</td>
                  <td><EmailStatusBadge status={c.emailStatus} /></td>
                  <td>{c.company?.country}</td>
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
