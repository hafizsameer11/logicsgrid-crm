import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { notFound } from "../errors";
import { logActivity } from "../activity";
import { templateInput } from "../validation";

export async function listTemplates(actor: Actor, kind?: "email" | "snippet") {
  requireScope(actor, "read");
  return prisma.template.findMany({ where: { deletedAt: null, kind }, orderBy: { name: "asc" } });
}

export async function getTemplate(actor: Actor, id: string) {
  requireScope(actor, "read");
  const t = await prisma.template.findFirst({
    where: { id, deletedAt: null },
    include: { versions: { orderBy: { version: "desc" } } },
  });
  if (!t) notFound("Template");
  return t;
}

export async function createTemplate(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = templateInput.parse(input);
  return prisma.$transaction(async (tx) => {
    const t = await tx.template.create({ data: { ...data, version: 1 } });
    await tx.templateVersion.create({ data: { templateId: t.id, version: 1, subject: t.subject, bodyHtml: t.bodyHtml } });
    await logActivity(tx, actor, "create", "template", t.id, null, t);
    return t;
  });
}

/** Every content change creates a new version; drafts keep a pointer to the version they started from. */
export async function updateTemplate(actor: Actor, id: string, input: unknown) {
  requireScope(actor, "write");
  const data = templateInput.partial().parse(input);
  const before = await prisma.template.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Template");
  const contentChanged =
    (data.subject !== undefined && data.subject !== before.subject) || (data.bodyHtml !== undefined && data.bodyHtml !== before.bodyHtml);
  return prisma.$transaction(async (tx) => {
    const version = contentChanged ? before.version + 1 : before.version;
    const t = await tx.template.update({ where: { id }, data: { ...data, version } });
    if (contentChanged) {
      await tx.templateVersion.create({ data: { templateId: id, version, subject: t.subject, bodyHtml: t.bodyHtml } });
    }
    await logActivity(tx, actor, "update", "template", id, before, t);
    return t;
  });
}

export async function deleteTemplate(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.template.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Template");
  return prisma.$transaction(async (tx) => {
    await tx.template.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(tx, actor, "delete", "template", id, before, null);
  });
}

export async function templateVersion(templateId: string, version: number) {
  return prisma.templateVersion.findUnique({ where: { templateId_version: { templateId, version } } });
}
