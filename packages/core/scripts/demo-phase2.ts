/**
 * Fills a local database with phase 2 demo data: one sequence with enrolled
 * contacts, approved emails on the schedule and a few inbound replies.
 * Sends nothing. Run: npx tsx scripts/demo-phase2.ts
 */
import "./env";
import { prisma } from "../src/db";
import { userActor } from "../src/actor";
import { createSequence, enrollContacts, generateDueSteps } from "../src/services/sequences";
import { approveDraft } from "../src/services/emails";
import { processInbound } from "../src/services/inbox";

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: "admin", disabledAt: null }, orderBy: { createdAt: "asc" } });
  const mailbox = await prisma.mailbox.findFirst({ where: { active: true } });
  if (!admin || !mailbox) throw new Error("Needs an admin user and an active mailbox");
  const actor = userActor(admin);
  const contacts = await prisma.contact.findMany({ where: { deletedAt: null, unsubscribed: false, email: { not: null } }, include: { company: true }, orderBy: { createdAt: "asc" } });

  let seq = await prisma.sequence.findFirst({ where: { name: "Agency intro, 3 steps", deletedAt: null } });
  if (!seq) {
    seq = await createSequence(actor, {
      name: "Agency intro, 3 steps",
      description: "Opener, a nudge three days later, and a last note a week after that.",
      mailboxId: mailbox.id,
      steps: [
        { delayDays: 0, sendTime: "09:30", subject: "Overflow dev help for {{company}}?", bodyTemplate: "Hi {{first_name|there}},\n\nI run LogicsGrid, a small dev team that agencies like {{company}} bring in when a build needs more hands than the studio has.\n\nWould a short call next week be useful?\n", threaded: false },
        { delayDays: 3, sendTime: "10:00", subject: "", bodyTemplate: "Hi {{first_name|there}},\n\nFloating this back up in case it got buried. Happy to send a couple of recent builds if that helps.\n", threaded: true },
        { delayDays: 7, sendTime: "09:30", subject: "", bodyTemplate: "Hi {{first_name|there}},\n\nLast note from me. If extra dev capacity ever comes up, just reply here.\n", threaded: true },
      ],
    });
  }
  const r = await enrollContacts(actor, { sequenceId: seq.id, contactIds: contacts.slice(0, 5).map((c) => c.id) });
  console.log("enrolled", r.enrolled, "skipped", r.skipped.length);
  const gen = await generateDueSteps({});
  console.log("drafted", gen);
  const pending = await prisma.emailDraft.findMany({ where: { status: "pending_approval", enrollmentId: { not: null } }, take: 3 });
  for (const d of pending) {
    const a = await approveDraft(actor, d.id);
    console.log("scheduled", d.subject, (a as { scheduledAt: Date | null }).scheduledAt);
  }

  const replies = [
    { c: contacts[5], subject: "Re: dev capacity", text: "Hi Hafiz,\n\nGood timing, we have a Webflow to Next.js rebuild starting in January. Could you do a call Thursday afternoon?\n\nThanks" },
    { c: contacts[6], subject: "Automatic reply: dev capacity", text: "I'm out of the office until 6 January with limited access to email." },
    { c: contacts[7], subject: "Re: quick question", text: "Not right now, we're fully staffed until Q2. Try me again in March?" },
  ];
  for (const x of replies) {
    if (!x.c?.email) continue;
    await processInbound(mailbox.id, { from: x.c.email, to: mailbox.address, subject: x.subject, text: x.text, messageId: `<demo-${x.c.id}@demo.local>`, date: new Date(Date.now() - Math.random() * 6 * 3600_000) });
  }
  console.log("inbox", await prisma.message.count({ where: { direction: "inbound" } }));
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
