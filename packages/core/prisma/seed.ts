import "../scripts/env";
import bcrypt from "bcryptjs";
import { prisma } from "../src/db";
import { systemActor } from "../src/actor";
import { bulkImport } from "../src/services/leads";
import { createTemplate } from "../src/services/templates";
import { updateSettings } from "../src/services/settings";

/**
 * Demo data so every screen has something on it. Safe to re-run: imports dedupe.
 * Creates an admin only when SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are set.
 */
async function main() {
  if (process.env.SEED_ADMIN_EMAIL && process.env.SEED_ADMIN_PASSWORD) {
    await prisma.user.upsert({
      where: { email: process.env.SEED_ADMIN_EMAIL.toLowerCase() },
      create: { email: process.env.SEED_ADMIN_EMAIL.toLowerCase(), name: process.env.SEED_ADMIN_NAME ?? "Admin", role: "admin", passwordHash: await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD, 12) },
      update: {},
    });
    console.log(`admin: ${process.env.SEED_ADMIN_EMAIL}`);
  }

  const rows = [
    { companyName: "Northlight Studio", domain: "northlight-studio.example", segment: "Design agency", country: "UK", city: "Manchester", size: "2-10", fitScore: 88, fullName: "Amelia Hart", title: "Founder", email: "amelia@northlight-studio.example", customLine: "Your rebrand work for local breweries stood out" },
    { companyName: "Copper & Kite", domain: "copperkite.example", segment: "Marketing agency", country: "UK", city: "Bristol", size: "11-50", fitScore: 74, fullName: "Tom Ellis", title: "Managing Director", email: "tom@copperkite.example" },
    { companyName: "Brightside Digital", domain: "brightside.example", segment: "Marketing agency", country: "US", city: "Austin", size: "11-50", fitScore: 69, fullName: "Jordan Lee", title: "CEO", email: "jordan@brightside.example" },
    { companyName: "Fernwood Creative", domain: "fernwood.example", segment: "Design agency", country: "AU", city: "Melbourne", size: "2-10", fitScore: 81, fullName: "Priya Nair", title: "Creative Director", email: "priya@fernwood.example" },
    { companyName: "Kiwi Pixel", domain: "kiwipixel.example", segment: "Design agency", country: "NZ", city: "Wellington", size: "2-10", fitScore: 77, fullName: "Sam Walker", title: "Founder", email: "sam@kiwipixel.example" },
    { companyName: "Harbour PR", domain: "harbourpr.example", segment: "PR agency", country: "UK", city: "London", size: "11-50", fitScore: 52, fullName: "Grace Okafor", title: "Partner", email: "grace@harbourpr.example" },
    { companyName: "Summit Brand Co", domain: "summitbrand.example", segment: "Branding agency", country: "US", city: "Denver", size: "2-10", fitScore: 85, fullName: "Chris Morgan", title: "Founder", email: "chris@summitbrand.example" },
    { companyName: "Lumen Social", domain: "lumensocial.example", segment: "Social media agency", country: "AU", city: "Sydney", size: "2-10", fitScore: 63, fullName: "Ella Brown", title: "Director", email: "ella@lumensocial.example" },
  ];
  const r = await bulkImport(systemActor, rows, { source: "seed" });
  console.log("leads:", r);

  // spread seeded deals across stages so the board isn't one column
  const stages = ["new", "researched", "contacted", "replied", "meeting", "proposal", "new", "researched"] as const;
  const deals = await prisma.deal.findMany({ where: { company: { source: "seed" } }, orderBy: { createdAt: "asc" } });
  await Promise.all(deals.map((d, i) => prisma.deal.update({ where: { id: d.id }, data: { stage: stages[i % stages.length] } })));

  if (!(await prisma.template.count())) {
    await createTemplate(systemActor, {
      name: "First touch: white-label dev",
      kind: "email",
      mode: "plain",
      subject: "Dev capacity for {{company}}?",
      bodyHtml:
        "Hi {{first_name|there}},\n\n{{custom_line|I came across your agency and liked your recent work}}.\n\nWe're a small white-label team that builds websites and AI features for agencies like yours, under your brand. Agencies use us when they win more web work than their team can ship.\n\nWould it be useful if I sent over two recent builds we did for a design studio?\n\nThanks,",
    });
    await createTemplate(systemActor, {
      name: "Follow-up 1",
      kind: "email",
      mode: "plain",
      subject: "Re: Dev capacity for {{company}}?",
      bodyHtml: "Hi {{first_name|there}},\n\nJust floating this back up. If web builds ever pile up at {{company}}, we can take them on under your brand, usually within a week.\n\nWorth a 15 minute call?",
    });
    await createTemplate(systemActor, { name: "Case study line", kind: "snippet", mode: "rich", bodyHtml: "<p>Last quarter we shipped 14 WordPress and Webflow sites for a London design studio, all under their brand.</p>" });
  }

  const s = await prisma.setting.findUnique({ where: { key: "businessAddress" } });
  if (!s) await updateSettings(systemActor, { businessName: "LogicsGrid", businessAddress: "" });
  console.log("seed done");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
