import { prisma } from "../db";
import { logActivity } from "../activity";
import { verifyUnsubscribeToken } from "../email/render";

/** Public one-click unsubscribe. Logged as the contact acting through the link. */
export async function unsubscribeByToken(token: string) {
  const contactId = verifyUnsubscribeToken(token);
  if (!contactId) return { ok: false as const };
  const c = await prisma.contact.findUnique({ where: { id: contactId } });
  if (!c) return { ok: false as const };
  if (!c.unsubscribed) {
    await prisma.$transaction(async (tx) => {
      await tx.contact.update({ where: { id: c.id }, data: { unsubscribed: true } });
      // cancel anything not yet sent
      await tx.emailDraft.updateMany({
        where: { contactId: c.id, status: { in: ["pending_approval", "approved", "scheduled"] } },
        data: { status: "rejected", rejectionComment: "Contact unsubscribed" },
      });
      await logActivity(tx, { type: "user", id: null, name: "unsubscribe link", role: "member", scopes: [] }, "unsubscribe", "contact", c.id, { unsubscribed: false }, { unsubscribed: true });
    });
  }
  return { ok: true as const, email: c.email };
}
