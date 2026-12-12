"use client";
import { useState } from "react";
import { Button, ErrorText, Field, Input } from "@/components/ui";
import { api, errMsg } from "@/lib/client";
import { safeNext } from "@/lib/format";

export default function TotpPage() {
  const [code, setCode] = useState("");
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
          await api("/api/auth/totp", { body: { code } });
          window.location.assign(safeNext(new URLSearchParams(window.location.search).get("next")));
        } catch (err) {
          setError(errMsg(err));
          setLoading(false);
        }
      }}
    >
      <h1 className="text-[17px] font-semibold">Two-factor code</h1>
      <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app.</p>
      <ErrorText>{error}</ErrorText>
      <Field label="Code">
        <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
      </Field>
      <Button className="w-full" loading={loading}>Verify</Button>
    </form>
  );
}
