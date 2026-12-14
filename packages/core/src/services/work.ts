import { prisma } from "../db";
import { type Actor, requireScope } from "../actor";
import { notFound } from "../errors";
import { logActivity } from "../activity";
import { noteInput, pageInput, taskInput, type Page, type PageInput } from "../validation";

const taskWhere = (opts: { done?: boolean; dueBefore?: Date }) => ({ deletedAt: null, done: opts.done, dueAt: opts.dueBefore ? { lte: opts.dueBefore } : undefined });

export async function listTasksPage(actor: Actor, opts: { done?: boolean } & PageInput = {}) {
  const { limit, offset } = pageInput.parse(opts);
  const [items, total] = await Promise.all([listTasks(actor, { done: opts.done, limit, offset }), prisma.task.count({ where: taskWhere(opts) })]);
  return { items, total, limit, offset } satisfies Page<(typeof items)[number]>;
}

async function assertTargets(t: { contactId?: string | null; dealId?: string | null; companyId?: string | null }) {
  if (t.contactId && !(await prisma.contact.findFirst({ where: { id: t.contactId, deletedAt: null } }))) notFound("Contact");
  if (t.dealId && !(await prisma.deal.findFirst({ where: { id: t.dealId, deletedAt: null } }))) notFound("Deal");
  if (t.companyId && !(await prisma.company.findFirst({ where: { id: t.companyId, deletedAt: null } }))) notFound("Company");
}

export async function addNote(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = noteInput.parse(input);
  await assertTargets(data);
  return prisma.$transaction(async (tx) => {
    const note = await tx.note.create({ data: { ...data, actor: actor.type, createdBy: actor.name } });
    await logActivity(tx, actor, "create", "note", note.id, null, note);
    return note;
  });
}

export async function deleteNote(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.note.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Note");
  return prisma.$transaction(async (tx) => {
    await tx.note.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(tx, actor, "delete", "note", id, before, null);
  });
}

export async function createTask(actor: Actor, input: unknown) {
  requireScope(actor, "write");
  const data = taskInput.parse(input);
  await assertTargets(data);
  return prisma.$transaction(async (tx) => {
    const task = await tx.task.create({ data: { ...data, createdBy: actor.name } });
    await logActivity(tx, actor, "create", "task", task.id, null, task);
    return task;
  });
}

export async function updateTask(actor: Actor, id: string, input: { text?: string; dueAt?: Date | string | null; done?: boolean }) {
  requireScope(actor, "write");
  const before = await prisma.task.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Task");
  const data: { text?: string; dueAt?: Date | null; done?: boolean } = {};
  if (input.text !== undefined) data.text = String(input.text).trim();
  if (input.dueAt !== undefined) data.dueAt = input.dueAt ? new Date(input.dueAt) : null;
  if (input.done !== undefined) data.done = !!input.done;
  return prisma.$transaction(async (tx) => {
    const after = await tx.task.update({ where: { id }, data });
    await logActivity(tx, actor, before.done !== after.done ? (after.done ? "complete" : "reopen") : "update", "task", id, before, after);
    return after;
  });
}

export async function deleteTask(actor: Actor, id: string) {
  requireScope(actor, "write");
  const before = await prisma.task.findFirst({ where: { id, deletedAt: null } });
  if (!before) notFound("Task");
  return prisma.$transaction(async (tx) => {
    await tx.task.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(tx, actor, "delete", "task", id, before, null);
  });
}

export async function listTasks(actor: Actor, opts: { done?: boolean; dueBefore?: Date; limit?: number; offset?: number } = {}) {
  requireScope(actor, "read");
  return prisma.task.findMany({
    where: taskWhere(opts),
    orderBy: [{ done: "asc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
    take: opts.limit ?? 500,
    skip: opts.offset ?? 0,
    include: {
      contact: { select: { id: true, firstName: true, lastName: true, email: true } },
      deal: { select: { id: true, title: true } },
      company: { select: { id: true, name: true } },
    },
  });
}

/** Every touch on a contact or company, newest first: activity log rows, notes, tasks, emails. */
export async function timeline(actor: Actor, target: { contactId?: string; companyId?: string }) {
  requireScope(actor, "read");
  const ids: { entity: string; id: string }[] = [];
  if (target.contactId) {
    ids.push({ entity: "contact", id: target.contactId });
    const [notes, tasks, drafts] = await Promise.all([
      prisma.note.findMany({ where: { contactId: target.contactId }, select: { id: true } }),
      prisma.task.findMany({ where: { contactId: target.contactId }, select: { id: true } }),
      prisma.emailDraft.findMany({ where: { contactId: target.contactId }, select: { id: true } }),
    ]);
    notes.forEach((n) => ids.push({ entity: "note", id: n.id }));
    tasks.forEach((n) => ids.push({ entity: "task", id: n.id }));
    drafts.forEach((n) => ids.push({ entity: "email", id: n.id }));
  }
  if (target.companyId) {
    ids.push({ entity: "company", id: target.companyId });
    const [deals, notes, tasks, contacts] = await Promise.all([
      prisma.deal.findMany({ where: { companyId: target.companyId }, select: { id: true } }),
      prisma.note.findMany({ where: { companyId: target.companyId }, select: { id: true } }),
      prisma.task.findMany({ where: { companyId: target.companyId }, select: { id: true } }),
      prisma.contact.findMany({ where: { companyId: target.companyId }, select: { id: true } }),
    ]);
    deals.forEach((n) => ids.push({ entity: "deal", id: n.id }));
    notes.forEach((n) => ids.push({ entity: "note", id: n.id }));
    tasks.forEach((n) => ids.push({ entity: "task", id: n.id }));
    contacts.forEach((n) => ids.push({ entity: "contact", id: n.id }));
  }
  if (!ids.length) return [];
  return prisma.activityLog.findMany({
    where: { OR: ids.map((x) => ({ entity: x.entity, entityId: x.id })) },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}
