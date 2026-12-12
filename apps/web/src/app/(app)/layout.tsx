import { prisma } from "@crm/core";
import { requireUser } from "@/lib/session";
import { Sidebar } from "@/components/sidebar";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [pending, unread] = await Promise.all([
    user.role === "admin" ? prisma.approval.count({ where: { status: "pending" } }) : 0,
    prisma.message.count({ where: { direction: "inbound", readAt: null } }),
  ]);
  return (
    <div className="flex min-h-full">
      <Sidebar user={{ name: user.name, email: user.email, role: user.role, totpEnabled: user.totpEnabled }} pending={pending} unread={unread} />
      <main className="min-w-0 flex-1">
        <div className="mx-auto max-w-[1280px] px-6 py-5">{children}</div>
      </main>
    </div>
  );
}
