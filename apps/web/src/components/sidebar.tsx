"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Building2, Crosshair, CalendarClock, CheckSquare, FileText, Inbox, KanbanSquare, LayoutGrid, ListOrdered, LogOut, Mail, Settings, ShieldCheck, Upload, Users } from "lucide-react";
import { cn } from "@/components/ui";
import { LogoMark } from "@/components/logo";
import { api } from "@/lib/client";

type Item = { href: string; label: string; icon: typeof Mail; admin?: boolean; count?: "pending" | "unread" };
const GROUPS: { label: string | null; items: Item[] }[] = [
  { label: null, items: [
    { href: "/leads", label: "Leads", icon: Crosshair },
    { href: "/", label: "Overview", icon: LayoutGrid },
    { href: "/inbox", label: "Inbox", icon: Inbox, count: "unread" },
  ] },
  { label: "Records", items: [
    { href: "/companies", label: "Companies", icon: Building2 },
    { href: "/contacts", label: "Contacts", icon: Users },
    { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
    { href: "/tasks", label: "Tasks", icon: CheckSquare },
  ] },
  { label: "Outreach", items: [
    { href: "/emails", label: "Emails", icon: Mail },
    { href: "/approvals", label: "Approvals", icon: ShieldCheck, admin: true, count: "pending" },
    { href: "/schedule", label: "Schedule", icon: CalendarClock },
    { href: "/sequences", label: "Sequences", icon: ListOrdered },
    { href: "/templates", label: "Templates", icon: FileText },
  ] },
  { label: "Data", items: [
    { href: "/import", label: "Import", icon: Upload },
    { href: "/activity", label: "Activity log", icon: Activity },
  ] },
];

export function Sidebar({ user, pending, unread = 0 }: { user: { name: string; email: string; role: string; totpEnabled: boolean }; pending: number; unread?: number }) {
  const path = usePathname();
  const item = (n: Item) => {
    const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
    const count = n.count === "pending" ? pending : n.count === "unread" ? unread : 0;
    return (
      <Link
        key={n.href}
        href={n.href}
        className={cn(
          "flex h-7 items-center gap-2 rounded-[4px] px-2 text-[13px] text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900",
          active && "bg-white font-medium text-zinc-900 shadow-[0_0_0_1px_var(--color-border)]",
        )}
      >
        <n.icon className={cn("h-[15px] w-[15px] text-zinc-400", active && "text-zinc-700")} strokeWidth={1.75} />
        <span className="flex-1 truncate">{n.label}</span>
        {count > 0 ? <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{count}</span> : null}
      </Link>
    );
  };
  return (
    <aside className="sticky top-0 flex h-screen w-[216px] shrink-0 flex-col border-r border-border bg-sidebar">
      <div className="flex h-12 items-center gap-2 border-b border-border px-3.5">
        <LogoMark />
        <span className="text-[13px] font-semibold text-zinc-900">LogicsGrid</span>
        <span className="text-[13px] text-zinc-400">CRM</span>
      </div>
      <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {GROUPS.map((g, i) => (
          <div key={i}>
            {g.label ? <div className="mb-1 px-2 text-[11px] font-medium text-zinc-400">{g.label}</div> : null}
            <div className="space-y-px">{g.items.filter((n) => !n.admin || user.role === "admin").map(item)}</div>
          </div>
        ))}
      </nav>
      <div className="border-t border-border px-2 py-2">
        {!user.totpEnabled ? (
          <Link href="/settings" className="mb-1 flex items-center gap-2 rounded-[4px] px-2 py-1.5 text-[12px] text-[#8a4b0b] hover:bg-[#fbf1e4]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#c97a1e]" /> Two-factor is off
          </Link>
        ) : null}
        {item({ href: "/settings", label: "Settings", icon: Settings })}
        <div className="mt-1 flex items-center gap-2 px-2 py-1.5">
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[12.5px] font-medium text-zinc-800">{user.name}</div>
            <div className="truncate text-[11.5px] text-zinc-500">{user.email}</div>
          </div>
          <button
            title="Sign out"
            className="rounded-[4px] p-1 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-800"
            onClick={async () => {
              await api("/api/auth/logout", { method: "POST" });
              window.location.assign("/login");
            }}
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
}
