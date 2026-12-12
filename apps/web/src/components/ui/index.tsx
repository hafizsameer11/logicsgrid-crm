"use client";
import * as React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/format";
export { cn };

type ButtonVariant = "default" | "secondary" | "outline" | "ghost" | "destructive" | "success" | "accent";
const buttonVariants: Record<ButtonVariant, string> = {
  default: "bg-ink text-white hover:bg-ink-hover",
  accent: "bg-primary text-white hover:bg-primary-hover",
  secondary: "bg-muted text-foreground hover:bg-zinc-200",
  outline: "border border-border-strong bg-surface text-foreground hover:bg-zinc-50",
  ghost: "text-zinc-600 hover:bg-zinc-100 hover:text-foreground",
  destructive: "border border-border-strong bg-surface text-destructive hover:bg-red-50 hover:border-red-200",
  success: "bg-primary text-white hover:bg-primary-hover",
};

export const Button = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md" | "icon"; loading?: boolean }
>(({ className, variant = "default", size = "md", loading, disabled, children, ...props }, ref) => (
  <button
    ref={ref}
    disabled={disabled || loading}
    className={cn(
      "inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45",
      size === "sm" && "h-7 px-2.5 text-[12px]",
      size === "md" && "h-8 px-3",
      size === "icon" && "h-7 w-7",
      buttonVariants[variant],
      className,
    )}
    {...props}
  >
    {loading ? <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" /> : null}
    {children}
  </button>
));
Button.displayName = "Button";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      "h-8 w-full rounded-md border border-border-strong bg-surface px-2.5 text-[13px] transition-colors placeholder:text-zinc-400 hover:border-zinc-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:bg-muted disabled:text-zinc-500",
      className,
    )}
    {...props}
  />
));
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn("w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 text-[13px] transition-colors placeholder:text-zinc-400 hover:border-zinc-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:bg-muted", className)}
    {...props}
  />
));
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <select
    ref={ref}
    className={cn("h-8 cursor-pointer rounded-md border border-border-strong bg-surface pl-2 pr-7 text-[13px] hover:border-zinc-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:cursor-default disabled:bg-muted", className)}
    {...props}
  />
));
Select.displayName = "Select";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("mb-1 block text-[12px] font-medium text-zinc-600", className)} {...props} />;
}

export function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-border bg-surface", className)} {...props} />;
}
export function CardHeader({ title, action, className }: { title: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-h-10 items-center justify-between gap-3 border-b border-border px-3.5 py-2", className)}>
      <h3 className="text-[13px] font-medium text-foreground">{title}</h3>
      {action}
    </div>
  );
}

const badgeTones = {
  default: { box: "bg-zinc-100 text-zinc-700", dot: "bg-zinc-400" },
  blue: { box: "bg-[#eef2f7] text-[#2f4a6d]", dot: "bg-[#5b7aa3]" },
  green: { box: "bg-primary-soft text-[#185a42]", dot: "bg-primary" },
  amber: { box: "bg-[#fbf1e4] text-[#8a4b0b]", dot: "bg-[#c97a1e]" },
  red: { box: "bg-[#fbecea] text-[#8a1c12]", dot: "bg-[#c4422f]" },
  purple: { box: "bg-[#f1eef6] text-[#4b3a6e]", dot: "bg-[#7a64a8]" },
};
export function Badge({ tone = "default", className, children, dot = true }: { tone?: keyof typeof badgeTones; className?: string; children: React.ReactNode; dot?: boolean }) {
  const t = badgeTones[tone] ?? badgeTones.default;
  return (
    <span className={cn("inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-[3px] px-1.5 text-[11.5px] font-medium capitalize", t.box, className)}>
      {dot ? <span className={cn("h-1.5 w-1.5 rounded-full", t.dot)} /> : null}
      {children}
    </span>
  );
}

export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-zinc-950/30 p-4 pt-[10vh]" onMouseDown={onClose}>
      <div className={cn("w-full rounded-lg bg-surface shadow-pop", wide ? "max-w-3xl" : "max-w-lg")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <h2 className="text-[14px] font-medium">{title}</h2>
          <button onClick={onClose} className="rounded p-1 hover:bg-muted" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export function ErrorText({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return <p className="rounded-md border border-[#f0d0cb] bg-[#fbecea] px-3 py-2 text-[13px] text-[#8a1c12]">{children}</p>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-[13px] text-muted-foreground">{children}</div>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
      <div className="min-w-0">
        <h1 className="text-[17px] font-semibold leading-7 text-zinc-900">{title}</h1>
        {description ? <p className="text-[12.5px] text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Table({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full border-collapse text-[13px] [&_th]:h-8 [&_th]:border-b [&_th]:border-border [&_th]:bg-zinc-50 [&_th]:px-3 [&_th]:text-left [&_th]:text-[11.5px] [&_th]:font-medium [&_th]:text-zinc-500 [&_th]:whitespace-nowrap [&_td]:h-9 [&_td]:border-b [&_td]:border-zinc-100 [&_td]:px-3 [&_td]:py-1.5 [&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr:hover]:bg-zinc-50">
        {children}
      </table>
    </div>
  );
}
