"use client";
import { useState } from "react";
import { Button, ErrorText, Field, Input } from "@/components/ui";
import { api, errMsg } from "@/lib/client";

export function SetupForm() {
  const [form, setForm] = useState({ name: "", email: "", password: "" });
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
          await api("/api/auth/setup", { body: form });
          window.location.assign("/settings?welcome=1");
        } catch (err) {
          setError(errMsg(err));
          setLoading(false);
        }
      }}
    >
      <h1 className="text-[17px] font-semibold">Create the admin account</h1>
      <p className="text-sm text-muted-foreground">This runs once. You can add team members later in Settings.</p>
      <ErrorText>{error}</ErrorText>
      <Field label="Your name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
      <Field label="Email"><Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <Field label="Password (10+ characters)"><Input type="password" minLength={10} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
      <Button className="w-full" loading={loading}>Create account</Button>
    </form>
  );
}
