import "server-only";
import { listMailboxes, listTemplates, MERGE_FIELDS, type Actor } from "@crm/core";

export async function composerData(actor: Actor) {
  const [mailboxes, templates] = await Promise.all([listMailboxes(actor), listTemplates(actor)]);
  return {
    mailboxes: mailboxes.filter((m) => m.active).map((m) => ({ id: m.id, address: m.address, fromName: m.fromName })),
    templates: templates.map((t) => ({ id: t.id, name: t.name, kind: t.kind, subject: t.subject, bodyHtml: t.bodyHtml, mode: t.mode })),
    mergeFields: MERGE_FIELDS.map((f) => ({ key: f.key, label: f.label })),
  };
}
