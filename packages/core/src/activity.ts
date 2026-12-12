import type { Prisma } from "@prisma/client";
import type { Actor } from "./actor";
import type { Tx } from "./db";

function clean(v: unknown): Prisma.InputJsonValue | undefined {
  if (v === undefined || v === null) return undefined;
  // strip secrets and make JSON-safe
  return JSON.parse(
    JSON.stringify(v, (k, val) => (/password|secret|hash/i.test(k) ? "[redacted]" : val)),
  ) as Prisma.InputJsonValue;
}

export async function logActivity(
  tx: Tx,
  actor: Actor,
  action: string,
  entity: string,
  entityId: string | null,
  before?: unknown,
  after?: unknown,
) {
  await tx.activityLog.create({
    data: {
      actor: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action,
      entity,
      entityId,
      before: clean(before),
      after: clean(after),
    },
  });
}
