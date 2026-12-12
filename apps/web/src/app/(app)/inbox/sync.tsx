"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

export function SyncButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  return (
    <div className="flex items-center gap-2">
      {msg ? <span className="text-[12px] text-zinc-500">{msg}</span> : null}
      <Button variant="outline" loading={busy} onClick={async () => {
        setBusy(true);
        setMsg("");
        try {
          const r = await api<{ mailboxId: string; fetched: number; imported: number; error?: string }[]>("/inbox/sync", { method: "POST" });
          const errs = r.filter((x) => x.error);
          setMsg(errs.length ? `${errs.length} mailbox${errs.length > 1 ? "es" : ""} failed: ${errs[0]!.error}` : `Checked ${r.length} mailbox${r.length === 1 ? "" : "es"}, ${r.reduce((a, x) => a + (x.imported), 0)} new`);
          router.refresh();
        } catch (e) { setMsg(errMsg(e)); }
        setBusy(false);
      }}><RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} /> Sync now</Button>
    </div>
  );
}
