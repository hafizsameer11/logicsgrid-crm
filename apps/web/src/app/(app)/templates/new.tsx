"use client";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { api } from "@/lib/client";

export function NewTemplate() {
  const router = useRouter();
  const make = async (kind: "email" | "snippet") => {
    const name = prompt(kind === "email" ? "Template name" : "Snippet name");
    if (!name) return;
    const t = await api<{ id: string }>("/templates", { body: { name, kind, subject: "", bodyHtml: "", mode: kind === "email" ? "plain" : "rich" } });
    router.push(`/templates/${t.id}`);
  };
  return (
    <>
      <Button variant="outline" onClick={() => make("snippet")}><Plus className="h-4 w-4" /> Snippet</Button>
      <Button onClick={() => make("email")}><Plus className="h-4 w-4" /> Template</Button>
    </>
  );
}
