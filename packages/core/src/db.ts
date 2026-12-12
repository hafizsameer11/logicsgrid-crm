import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { __crmPrisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.__crmPrisma ??
  new PrismaClient({ log: process.env.PRISMA_LOG ? ["query", "warn", "error"] : ["warn", "error"] });

if (process.env.NODE_ENV !== "production") globalForPrisma.__crmPrisma = prisma;

export type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
