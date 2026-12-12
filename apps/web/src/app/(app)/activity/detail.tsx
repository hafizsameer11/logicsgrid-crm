"use client";
import { useState } from "react";
import { Dialog } from "@/components/ui";

export function LogDetail({ before, after }: { before: unknown; after: unknown }) {
  const [open, setOpen] = useState(false);
  if (!before && !after) return null;
  return (
    <>
      <button className="text-xs text-primary hover:underline" onClick={() => setOpen(true)}>details</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Change details" wide>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div><div className="mb-1 font-medium">Before</div><pre className="max-h-96 overflow-auto rounded bg-zinc-50 p-2">{JSON.stringify(before, null, 2) ?? "–"}</pre></div>
          <div><div className="mb-1 font-medium">After</div><pre className="max-h-96 overflow-auto rounded bg-zinc-50 p-2">{JSON.stringify(after, null, 2) ?? "–"}</pre></div>
        </div>
      </Dialog>
    </>
  );
}
