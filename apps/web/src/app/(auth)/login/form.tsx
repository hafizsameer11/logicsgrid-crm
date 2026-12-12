"use client";
import { useState } from "react";
import { Button, ErrorText, Field, Input } from "@/components/ui";
import { api, errMsg } from "@/lib/client";
import { safeNext } from "@/lib/format";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setLoading(true);
        setError("");
        try {
          const r = await api<{ needsTotp: boolean }>("/api/auth/login", { body: { email, password } });
          const next = safeNext(new URLSearchParams(window.location.search).get("next"));
          window.location.assign(r.needsTotp ? `/login/totp${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}` : next);
        } catch (err) {
          setError(errMsg(err));
          setLoading(false);
        }
      }}
    >
      <div><h1 className="text-[17px] font-semibold">Sign in</h1><p className="text-[12.5px] text-zinc-500">Use your workspace email and password.</p></div>
      <ErrorText>{error}</ErrorText>
      <Field label="Email">
        <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
      </Field>
      <Field label="Password">
        <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Button className="w-full" loading={loading}>Sign in</Button>
    </form>
  );
}
