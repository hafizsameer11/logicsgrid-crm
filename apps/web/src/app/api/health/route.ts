import { prisma } from "@crm/core";

export const dynamic = "force-dynamic";

/** For Docker/Dokploy health checks: 200 when the app can reach the database. */
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false, error: "database unreachable" }, { status: 503 });
  }
}
