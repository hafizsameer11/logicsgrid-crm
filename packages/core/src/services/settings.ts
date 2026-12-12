import { z } from "zod";
import { prisma } from "../db";
import { type Actor, requireAdmin, requireScope } from "../actor";
import { logActivity } from "../activity";

export const settingsSchema = z.object({
  businessName: z.string().default("LogicsGrid"),
  businessAddress: z.string().default(""),
  unsubscribeText: z.string().default("If you'd rather not hear from me, reply \"unsubscribe\" or use this link: {{unsubscribe_url}}"),
  unsubscribeMailto: z.string().default(""),
  publicBaseUrl: z.string().default(process.env.PUBLIC_BASE_URL ?? "http://localhost:3100"),
  testRecipient: z.string().default(""),
  // scheduling: cold email only lands in the recipient's business hours, in their own time zone
  defaultTimezone: z.string().default("Europe/London"),
  recipientStart: z.string().regex(/^\d{1,2}:\d{2}$/).default("09:00"),
  recipientEnd: z.string().regex(/^\d{1,2}:\d{2}$/).default("17:00"),
  recipientDays: z.string().regex(/^[1-7](,[1-7])*$/).default("1,2,3,4,5"),
  enforceRecipientHours: z.enum(["true", "false"]).default("true"),
  // email verification before approval
  verifierProvider: z.enum(["none", "millionverifier", "zerobounce"]).default("none"),
  requireVerifiedEmail: z.enum(["true", "false"]).default("true"),
  /** catch-all and "unknown" results; many small agencies use catch-all domains */
  allowRiskyEmail: z.enum(["true", "false"]).default("true"),
  /** re-check an address whose last check is older than this many days */
  reverifyAfterDays: z.string().regex(/^\d{1,3}$/).default("60"),
  // tests
  testSubjectPrefix: z.string().max(40).default("[TEST] "),
  // follow-ups queued when a first email is approved (day 3 and day 7 by default)
  followUpSequenceId: z.string().default(""),
  followUpsByDefault: z.enum(["true", "false"]).default("true"),
});
export type Settings = z.infer<typeof settingsSchema>;

export async function getSettings(): Promise<Settings> {
  const rows = await prisma.setting.findMany();
  const obj: Record<string, string> = {};
  for (const r of rows) obj[r.key] = r.value;
  return settingsSchema.parse(obj);
}

export async function readSettings(actor: Actor) {
  requireScope(actor, "read");
  return getSettings();
}

export async function updateSettings(actor: Actor, input: unknown) {
  requireAdmin(actor, "change settings");
  const before = await getSettings();
  const patch = settingsSchema.partial().parse(input);
  await prisma.$transaction(async (tx) => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    }
    await logActivity(tx, actor, "update", "settings", null, before, patch);
  });
  return getSettings();
}
