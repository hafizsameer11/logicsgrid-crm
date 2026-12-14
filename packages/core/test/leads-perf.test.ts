import { it, expect } from "vitest";
import { prisma } from "../src/db";
import { reset, makeUsers } from "./helpers";
import { listLeads, leadStageCounts } from "../src/services/leads";

it("lists 6,000 companies fast", async () => {
  await reset();
  const u = await makeUsers();
  const segs = ["Hiring dev roles", "Small design agency", "Marketing agency", "Web & digital agency", "White-label keyword", null];
  await prisma.$executeRawUnsafe(`
    INSERT INTO companies (id, name, domain, segment, country, size, fit_score, tags, status, updated_at)
    SELECT 'c'||g, 'Company '||g, 'co'||g||'.example', (ARRAY['Hiring dev roles','Small design agency','Marketing agency','Web & digital agency','White-label keyword',NULL])[1 + g % 6],
      (ARRAY['UK','US','AU','NZ'])[1 + g % 4], (1 + g % 60)::text, g % 100, CASE WHEN g % 5 = 0 THEN ARRAY['apollo-2026-12'] ELSE ARRAY['target'] END, 'active', now()
    FROM generate_series(1, 6000) g`);
  await prisma.$executeRawUnsafe(`
    INSERT INTO contacts (id, company_id, first_name, email, email_status, is_decision_maker, updated_at)
    SELECT 'p'||g, 'c'||(1 + g % 6000), 'Person '||g, 'p'||g||'@co'||(1 + g % 6000)||'.example',
      (ARRAY['valid','risky','unverified','bounced']::"EmailStatus"[])[1 + g % 4], g % 3 = 0, now()
    FROM generate_series(1, 7000) g`);
  await prisma.$executeRawUnsafe(`
    INSERT INTO email_drafts (id, contact_id, subject, body_html, status, author_type, author_name, sent_at, updated_at)
    SELECT 'd'||g, 'p'||g, 'Hi', '<p>x</p>', (ARRAY['draft','pending_approval','scheduled','sent','sent']::"DraftStatus"[])[1 + g % 5], 'user', 'A',
      CASE WHEN g % 5 >= 3 THEN now() - interval '2 days' END, now()
    FROM generate_series(1, 4000) g`);
  await prisma.$executeRawUnsafe(`
    INSERT INTO messages (id, contact_id, direction, subject, classification, message_id_header)
    SELECT 'm'||g, 'p'||(g * 7), 'inbound', 'Re', (ARRAY['interested','other','not_interested'])[1 + g % 3], '<m'||g||'>'
    FROM generate_series(1, 500) g`);
  await prisma.$executeRawUnsafe(`ANALYZE`);
  const t0 = performance.now();
  const page = await listLeads(u.adminA, { limit: 50 });
  const t1 = performance.now();
  const counts = await leadStageCounts(u.adminA, {});
  const t2 = performance.now();
  const filtered = await listLeads(u.adminA, { category: "web", stage: "ready_risky", fitMin: 50 });
  const t3 = performance.now();
  console.log(`list ${Math.round(t1 - t0)}ms, counts ${Math.round(t2 - t1)}ms, filtered ${Math.round(t3 - t2)}ms; total ${page.total}`, counts.stages);
  expect(page.total).toBe(6000);
  expect(filtered.items.every((x) => x.stage === "ready_risky" && x.segment === "Web & digital agency" && (x.fitScore ?? 0) >= 50)).toBe(true);
  expect(filtered.items.length).toBeGreaterThan(0);
  expect(t1 - t0).toBeLessThan(1500);
});
