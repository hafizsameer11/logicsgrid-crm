import { LogoMark } from "@/components/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-full flex-col bg-background">
      <header className="flex h-12 items-center gap-2 border-b border-border px-5">
        <LogoMark />
        <span className="text-[13px] font-semibold">LogicsGrid</span>
        <span className="text-[13px] text-zinc-400">CRM</span>
      </header>
      <div className="flex flex-1 items-start justify-center px-4 pt-[14vh]">
        <div className="w-full max-w-[340px]">{children}</div>
      </div>
      <footer className="px-5 py-4 text-[12px] text-zinc-400">Private workspace. Access is logged.</footer>
    </main>
  );
}
