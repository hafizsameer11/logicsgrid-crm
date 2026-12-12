"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Plus } from "lucide-react";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorText, Field, Input, Select, Table, Textarea, cn } from "@/components/ui";
import { DAYS, TIMEZONES } from "@/lib/format";
import { api, errMsg, fmtDate } from "@/lib/client";

function Saved({ show }: { show: boolean }) {
  return show ? <span className="text-sm text-green-700">Saved</span> : null;
}

export function AccountSection({ totpEnabled }: { totpEnabled: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  return (
    <Card>
      <CardHeader title="Your account" />
      <div className="grid gap-6 p-4 md:grid-cols-2">
        <div>
          <h4 className="mb-2 text-sm font-medium">Two-factor authentication {totpEnabled ? <Badge tone="green">on</Badge> : <Badge tone="amber">off</Badge>}</h4>
          <ErrorText>{error}</ErrorText>
          {!totpEnabled && !setup ? (
            <Button variant="outline" onClick={async () => {
              setError("");
              try { setSetup(await api("/api/auth/2fa", { body: { action: "begin" } })); } catch (e) { setError(errMsg(e)); }
            }}>Set up 2FA</Button>
          ) : null}
          {setup ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Scan with Google Authenticator, 1Password or Authy, then enter the code.</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setup.qr} alt="2FA QR code" className="h-44 w-44 rounded border" />
              <p className="font-mono text-xs break-all">{setup.secret}</p>
              <div className="flex gap-2">
                <Input placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} className="w-32" />
                <Button onClick={async () => {
                  setError("");
                  try { await api("/api/auth/2fa", { body: { action: "confirm", code } }); setSetup(null); setCode(""); router.refresh(); } catch (e) { setError(errMsg(e)); }
                }}>Confirm</Button>
              </div>
            </div>
          ) : null}
          {totpEnabled ? (
            <div className="flex gap-2">
              <Input placeholder="Current code" value={code} onChange={(e) => setCode(e.target.value)} className="w-36" />
              <Button variant="outline" onClick={async () => {
                setError("");
                if (!confirm("Turn off 2FA? Your account will be protected by password only.")) return;
                try { await api("/api/auth/2fa", { body: { action: "disable", code } }); setCode(""); router.refresh(); } catch (e) { setError(errMsg(e)); }
              }}>Turn off</Button>
            </div>
          ) : null}
        </div>
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          setMsg("");
          try { await api("/api/auth/password", { body: pw }); setPw({ current: "", next: "" }); setMsg("Password changed."); } catch (err) { setMsg(errMsg(err)); }
        }}>
          <h4 className="text-sm font-medium">Change password</h4>
          <Field label="Current password"><Input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required /></Field>
          <Field label="New password (10+ characters)"><Input type="password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required /></Field>
          <div className="flex items-center gap-3"><Button variant="outline">Change password</Button><span className="text-sm">{msg}</span></div>
        </form>
      </div>
    </Card>
  );
}

export function BusinessSection({ settings }: { settings: Record<string, string> }) {
  const [form, setForm] = useState(settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => { setForm({ ...form, [k]: v }); setSaved(false); };
  return (
    <Card>
      <CardHeader title="Business details (compliance footer)" />
      <form className="grid gap-3 p-4 md:grid-cols-2" onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try { await api("/settings", { method: "PATCH", body: form }); setSaved(true); } catch (err) { setError(errMsg(err)); }
      }}>
        <div className="md:col-span-2"><ErrorText>{error}</ErrorText></div>
        <Field label="Business name"><Input value={form.businessName} onChange={(e) => set("businessName", e.target.value)} /></Field>
        <Field label="Business postal address (required for cold email: CAN-SPAM, PECR)"><Input value={form.businessAddress} onChange={(e) => set("businessAddress", e.target.value)} placeholder="1 High St, London, EC1A 1AA, UK" /></Field>
        <Field label="Unsubscribe line ({{unsubscribe_url}} becomes the link)" className="md:col-span-2"><Textarea rows={2} value={form.unsubscribeText} onChange={(e) => set("unsubscribeText", e.target.value)} /></Field>
        <Field label="Unsubscribe mailto address (optional, for List-Unsubscribe)"><Input value={form.unsubscribeMailto} onChange={(e) => set("unsubscribeMailto", e.target.value)} placeholder="unsubscribe@yourdomain.com" /></Field>
        <Field label="Public URL of this app (used in unsubscribe links)"><Input value={form.publicBaseUrl} onChange={(e) => set("publicBaseUrl", e.target.value)} /></Field>
        <div className="flex items-center gap-3 md:col-span-2"><Button>Save</Button><Saved show={saved} /></div>
      </form>
    </Card>
  );
}

type Mailbox = {
  id: string; address: string; fromName: string | null; smtpHost: string; smtpPort: number; smtpSecure: boolean; imapHost: string; imapPort: number;
  username: string; signatureHtml: string; dailyCap: number; active: boolean; paused: boolean; health: string; lastError: string | null; lastCheckedAt: string | null; imapSyncedAt: string | null;
  warmupEnabled: boolean; warmupStartCap: number; warmupIncrement: number; timezone: string; windowStart: string; windowEnd: string; sendDays: number[]; minGapMinutes: number; maxGapMinutes: number;
};

function DayPicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div className="flex gap-1">
      {DAYS.map((d) => {
        const on = value.includes(d.n);
        return (
          <button key={d.n} type="button" onClick={() => onChange(on ? value.filter((x) => x !== d.n) : [...value, d.n].sort())}
            className={cn("h-7 w-10 rounded-[4px] border text-[12px]", on ? "border-ink bg-ink text-white" : "border-border-strong bg-surface text-zinc-600 hover:bg-zinc-50")}>
            {d.short}
          </button>
        );
      })}
    </div>
  );
}

function ZoneSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const list = TIMEZONES.includes(value) ? TIMEZONES : [value, ...TIMEZONES];
  return <Select className="w-full" value={value} onChange={(e) => onChange(e.target.value)}>{list.map((z) => <option key={z} value={z}>{z}</option>)}</Select>;
}

export function SchedulingSection({ settings }: { settings: Record<string, string> }) {
  const [form, setForm] = useState(settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => { setForm({ ...form, [k]: v }); setSaved(false); };
  const days = (form.recipientDays ?? "1,2,3,4,5").split(",").map(Number);
  return (
    <Card id="scheduling">
      <CardHeader title="Sending rules" />
      <form className="grid gap-4 p-3.5 md:grid-cols-2" onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try { await api("/settings", { method: "PATCH", body: { defaultTimezone: form.defaultTimezone, recipientStart: form.recipientStart, recipientEnd: form.recipientEnd, recipientDays: form.recipientDays, enforceRecipientHours: form.enforceRecipientHours } }); setSaved(true); } catch (err) { setError(errMsg(err)); }
      }}>
        <div className="md:col-span-2"><ErrorText>{error}</ErrorText></div>
        <div className="md:col-span-2 text-[12.5px] text-zinc-600">
          Cold email only lands in the recipient&apos;s business hours, in their own time zone. The zone comes from the contact, or from the company&apos;s country (UK, US, AU, NZ) when the contact has none. Replies to people who wrote in can go any time.
        </div>
        <Field label="Recipient business hours">
          <div className="flex items-center gap-2">
            <Input type="time" className="w-28" value={form.recipientStart} onChange={(e) => set("recipientStart", e.target.value)} />
            <span className="text-zinc-400">to</span>
            <Input type="time" className="w-28" value={form.recipientEnd} onChange={(e) => set("recipientEnd", e.target.value)} />
          </div>
        </Field>
        <Field label="Recipient business days"><DayPicker value={days} onChange={(v) => set("recipientDays", v.join(","))} /></Field>
        <Field label="Fallback time zone (and the zone this app shows times in)"><ZoneSelect value={form.defaultTimezone} onChange={(v) => set("defaultTimezone", v)} /></Field>
        <label className="flex items-center gap-2 self-end pb-1.5 text-[13px]">
          <input type="checkbox" checked={form.enforceRecipientHours !== "false"} onChange={(e) => set("enforceRecipientHours", e.target.checked ? "true" : "false")} />
          Enforce quiet hours (recommended)
        </label>
        <div className="flex items-center gap-3 md:col-span-2"><Button>Save</Button><Saved show={saved} /></div>
      </form>
    </Card>
  );
}

const blankMailbox = {
  address: "", fromName: "", smtpHost: "smtp.hostinger.com", smtpPort: 465, smtpSecure: true, imapHost: "imap.hostinger.com", imapPort: 993, username: "", password: "", signatureHtml: "",
  dailyCap: 30, warmupEnabled: true, warmupStartCap: 5, warmupIncrement: 2, timezone: "Europe/London", windowStart: "00:00", windowEnd: "23:59", sendDays: [1, 2, 3, 4, 5, 6, 7], minGapMinutes: 4, maxGapMinutes: 9, paused: false, active: true,
};

export function VerificationSection({ settings, hasKey }: { settings: Record<string, string>; hasKey: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState(settings);
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => { setForm({ ...form, [k]: v }); setSaved(false); };
  return (
    <Card id="verification">
      <CardHeader title="Email verification and tests" />
      <form className="grid gap-4 p-3.5 md:grid-cols-2" onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          await api("/settings", { method: "PATCH", body: {
            verifierProvider: form.verifierProvider, requireVerifiedEmail: form.requireVerifiedEmail, allowRiskyEmail: form.allowRiskyEmail,
            reverifyAfterDays: form.reverifyAfterDays, testSubjectPrefix: form.testSubjectPrefix, followUpsByDefault: form.followUpsByDefault,
          } });
          if (key.trim()) { await api("/settings/verification-key", { method: "POST", body: { key: key.trim() } }); setKey(""); }
          setSaved(true);
          router.refresh();
        } catch (err) { setError(errMsg(err)); }
      }}>
        <div className="md:col-span-2"><ErrorText>{error}</ErrorText></div>
        <div className="md:col-span-2 text-[12.5px] text-zinc-600">
          Every email is checked before it can be approved. Addresses that haven&apos;t been checked recently are verified with the service below when you approve. Invalid addresses are blocked and their sequences stop.
        </div>
        <Field label="Verification service">
          <Select className="w-full" value={form.verifierProvider ?? "none"} onChange={(e) => set("verifierProvider", e.target.value)}>
            <option value="none">None (only addresses marked valid can be approved)</option>
            <option value="millionverifier">MillionVerifier</option>
            <option value="zerobounce">ZeroBounce</option>
          </Select>
        </Field>
        <Field label={hasKey ? "API key (saved; type a new one to replace it)" : "API key"}>
          <div className="flex gap-2">
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? "••••••••" : "Paste the key from your account"} />
            {hasKey ? (
              <Button type="button" variant="outline" onClick={async () => {
                if (!confirm("Remove the saved key?")) return;
                await api("/settings/verification-key", { method: "POST", body: { key: null } });
                router.refresh();
              }}>Remove</Button>
            ) : null}
          </div>
        </Field>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={form.requireVerifiedEmail !== "false"} onChange={(e) => set("requireVerifiedEmail", e.target.checked ? "true" : "false")} />
          Require a verified address before approving (recommended)
        </label>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={form.allowRiskyEmail !== "false"} onChange={(e) => set("allowRiskyEmail", e.target.checked ? "true" : "false")} />
          Allow catch-all and unknown results
        </label>
        <Field label="Check addresses again after (days)"><Input type="number" min={1} max={365} value={form.reverifyAfterDays ?? "60"} onChange={(e) => set("reverifyAfterDays", e.target.value)} /></Field>
        <Field label="Subject prefix for test emails (empty for none)"><Input value={form.testSubjectPrefix ?? ""} onChange={(e) => set("testSubjectPrefix", e.target.value)} placeholder="[TEST] " /></Field>
        <label className="flex items-start gap-2 text-[13px] md:col-span-2">
          <input type="checkbox" className="mt-0.5" checked={form.followUpsByDefault !== "false"} onChange={(e) => set("followUpsByDefault", e.target.checked ? "true" : "false")} />
          <span>
            Queue follow-ups on day 3 and day 7 when a first cold email is approved
            <span className="block text-[12px] text-zinc-500">
              They are written 24 hours before they&apos;re due and wait for approval, and stop on any reply, bounce or unsubscribe. Edit their wording in{" "}
              {form.followUpSequenceId ? <a className="underline" href={`/sequences/${form.followUpSequenceId}`}>Sequences</a> : "Sequences (made the first time it's used)"}.
            </span>
          </span>
        </label>
        <div className="flex items-center gap-3 md:col-span-2"><Button>Save</Button><Saved show={saved} /></div>
      </form>
    </Card>
  );
}

export function MailboxesSection({ mailboxes }: { mailboxes: Mailbox[] }) {
  const router = useRouter();
  const [edit, setEdit] = useState<(Partial<Mailbox> & { password?: string }) | null>(null);
  const [error, setError] = useState("");
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const e = edit ?? {};
  const upd = (patch: Partial<Mailbox> & { password?: string }) => setEdit({ ...edit, ...patch });
  return (
    <Card id="mailboxes">
      <CardHeader title="Sending mailboxes" action={<Button size="sm" variant="outline" onClick={() => setEdit(blankMailbox)}><Plus className="h-3.5 w-3.5" /> Add mailbox</Button>} />
      <p className="border-b border-zinc-100 px-3.5 py-2 text-[12.5px] text-zinc-500">Passwords are encrypted at rest. Use a separate sending domain with SPF, DKIM and DMARC set up, and let new mailboxes warm up before raising the cap.</p>
      {mailboxes.length === 0 ? <Empty>No mailboxes yet.</Empty> : (
        <Table>
          <thead><tr><th>Address</th><th>Status</th><th>Window</th><th>Cap</th><th>Warm-up</th><th>Last sync</th><th></th></tr></thead>
          <tbody>
            {mailboxes.map((m) => (
              <tr key={m.id}>
                <td><div className="font-mono text-[12.5px]">{m.address}</div><div className="text-[12px] text-zinc-500">{m.fromName}</div></td>
                <td className="text-[12.5px]">
                  {m.paused ? <span className="text-[#8a4b0b]">Paused</span> : m.health === "ok" ? <span className="text-primary">Healthy</span> : m.health === "error" ? <span className="text-destructive" title={m.lastError ?? ""}>Error</span> : <span className="text-zinc-500">Not tested</span>}
                  {testResult[m.id] ? <div className="max-w-56 truncate text-[11.5px] text-zinc-500" title={testResult[m.id]}>{testResult[m.id]}</div> : null}
                </td>
                <td className="text-[12.5px]"><span className="font-mono">{m.windowStart}–{m.windowEnd}</span> <span className="text-zinc-500">{m.timezone}</span><div className="text-[11.5px] text-zinc-500">{m.sendDays.length === 7 ? "Every day" : DAYS.filter((d) => m.sendDays.includes(d.n)).map((d) => d.short).join(" ")}</div></td>
                <td className="font-mono">{m.dailyCap}</td>
                <td className="text-[12.5px]">{m.warmupEnabled ? <>from <span className="font-mono">{m.warmupStartCap}</span>, +{m.warmupIncrement}/day</> : <span className="text-zinc-400">off</span>}</td>
                <td className="font-mono text-[12px] text-zinc-500">{m.imapSyncedAt ? fmtDate(m.imapSyncedAt, true) : "never"}</td>
                <td className="whitespace-nowrap text-right">
                  <Button size="sm" variant="ghost" loading={testing === m.id} onClick={async () => {
                    setTesting(m.id);
                    try {
                      const r = await api<{ ok: boolean; smtp: string; imap: string }>(`/mailboxes/${m.id}/test`, { method: "POST" });
                      setTestResult({ ...testResult, [m.id]: r.ok ? "SMTP and IMAP login ok" : `SMTP: ${r.smtp} · IMAP: ${r.imap}` });
                    } catch (err) { setTestResult({ ...testResult, [m.id]: errMsg(err) }); }
                    setTesting(null);
                    router.refresh();
                  }}>Test</Button>
                  <Button size="sm" variant="ghost" onClick={async () => { await api(`/mailboxes/${m.id}`, { method: "PATCH", body: { paused: !m.paused } }); router.refresh(); }}>{m.paused ? "Resume" : "Pause"}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEdit({ ...m, password: "" })}>Edit</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={e.id ? "Edit mailbox" : "Add mailbox"} wide>
        {edit ? (
          <form className="grid grid-cols-2 gap-3" onSubmit={async (ev) => {
            ev.preventDefault();
            setError("");
            const { id, health: _h, lastError: _l, lastCheckedAt: _c, imapSyncedAt: _s, ...body } = edit as Mailbox & { password?: string };
            if (id && !body.password) delete body.password;
            try {
              if (id) await api(`/mailboxes/${id}`, { method: "PATCH", body });
              else await api("/mailboxes", { body });
              setEdit(null);
              router.refresh();
            } catch (err) { setError(errMsg(err)); }
          }}>
            <div className="col-span-2"><ErrorText>{error}</ErrorText></div>
            <div className="col-span-2 text-[11.5px] font-medium uppercase tracking-wide text-zinc-400">Account</div>
            <Field label="Email address"><Input required type="email" value={e.address ?? ""} onChange={(x) => upd({ address: x.target.value, username: e.username || x.target.value })} /></Field>
            <Field label="From name"><Input value={e.fromName ?? ""} onChange={(x) => upd({ fromName: x.target.value })} /></Field>
            <Field label="SMTP host and port"><div className="flex gap-2"><Input value={e.smtpHost ?? ""} onChange={(x) => upd({ smtpHost: x.target.value })} /><Input className="w-24" type="number" value={e.smtpPort ?? 465} onChange={(x) => upd({ smtpPort: Number(x.target.value) })} /></div></Field>
            <Field label="IMAP host and port"><div className="flex gap-2"><Input value={e.imapHost ?? ""} onChange={(x) => upd({ imapHost: x.target.value })} /><Input className="w-24" type="number" value={e.imapPort ?? 993} onChange={(x) => upd({ imapPort: Number(x.target.value) })} /></div></Field>
            <Field label="Username"><Input required value={e.username ?? ""} onChange={(x) => upd({ username: x.target.value })} /></Field>
            <Field label={e.id ? "Password (blank keeps the current one)" : "Password"}><Input type="password" required={!e.id} value={e.password ?? ""} onChange={(x) => upd({ password: x.target.value })} /></Field>
            <label className="col-span-2 flex items-center gap-2 text-[13px]"><input type="checkbox" checked={e.smtpSecure ?? true} onChange={(x) => upd({ smtpSecure: x.target.checked })} /> SMTP over TLS (port 465)</label>

            <div className="col-span-2 mt-2 text-[11.5px] font-medium uppercase tracking-wide text-zinc-400">When this mailbox may send</div>
            <Field label="Sending window (mailbox time)"><div className="flex items-center gap-2"><Input type="time" className="w-28" value={e.windowStart ?? "00:00"} onChange={(x) => upd({ windowStart: x.target.value })} /><span className="text-zinc-400">to</span><Input type="time" className="w-28" value={e.windowEnd ?? "23:59"} onChange={(x) => upd({ windowEnd: x.target.value })} /></div></Field>
            <Field label="Mailbox time zone"><ZoneSelect value={e.timezone ?? "Europe/London"} onChange={(v) => upd({ timezone: v })} /></Field>
            <Field label="Sending days" className="col-span-2"><DayPicker value={e.sendDays ?? [1, 2, 3, 4, 5, 6, 7]} onChange={(v) => upd({ sendDays: v })} /></Field>
            <Field label="Gap between sends (minutes, random in range)"><div className="flex items-center gap-2"><Input type="number" min={0} className="w-20" value={e.minGapMinutes ?? 4} onChange={(x) => upd({ minGapMinutes: Number(x.target.value) })} /><span className="text-zinc-400">to</span><Input type="number" min={0} className="w-20" value={e.maxGapMinutes ?? 9} onChange={(x) => upd({ maxGapMinutes: Number(x.target.value) })} /></div></Field>
            <div className="self-end pb-1.5 text-[12px] text-zinc-500">Leave the window open all day if you write to AU/NZ from the UK; recipient business hours still apply.</div>

            <div className="col-span-2 mt-2 text-[11.5px] font-medium uppercase tracking-wide text-zinc-400">Volume</div>
            <Field label="Daily cap (hard limit)"><Input type="number" min={1} max={500} value={e.dailyCap ?? 30} onChange={(x) => upd({ dailyCap: Number(x.target.value) })} /></Field>
            <label className="flex items-center gap-2 self-end pb-1.5 text-[13px]"><input type="checkbox" checked={e.warmupEnabled ?? true} onChange={(x) => upd({ warmupEnabled: x.target.checked })} /> Warm-up ramp</label>
            {e.warmupEnabled ?? true ? (
              <>
                <Field label="Warm-up: first day's cap"><Input type="number" min={1} value={e.warmupStartCap ?? 5} onChange={(x) => upd({ warmupStartCap: Number(x.target.value) })} /></Field>
                <Field label="Warm-up: add per day"><Input type="number" min={0} value={e.warmupIncrement ?? 2} onChange={(x) => upd({ warmupIncrement: Number(x.target.value) })} /></Field>
              </>
            ) : null}
            <Field label="Signature (HTML, added to every email from this mailbox)" className="col-span-2"><Textarea rows={3} value={e.signatureHtml ?? ""} onChange={(x) => upd({ signatureHtml: x.target.value })} placeholder="<p>Hafiz<br>LogicsGrid · logicsgrid.co</p>" /></Field>
            <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button>Save mailbox</Button></div>
          </form>
        ) : null}
      </Dialog>
    </Card>
  );
}

type UserRow = { id: string; email: string; name: string; role: string; totpEnabled: boolean; disabledAt: string | null; createdAt: string };

export function UsersSection({ users, meId }: { users: UserRow[]; meId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "member" });
  const [error, setError] = useState("");
  return (
    <Card>
      <CardHeader title="Team" action={<Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Add user</Button>} />
      <Table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>2FA</th><th></th></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}{u.disabledAt ? <Badge tone="red" className="ml-1">disabled</Badge> : null}</td>
              <td>{u.email}</td>
              <td>{u.role}</td>
              <td>{u.totpEnabled ? "on" : "off"}</td>
              <td>{u.id !== meId ? (
                <Button size="sm" variant="ghost" onClick={async () => {
                  await api(`/users/${u.id}`, { method: "PATCH", body: { disabled: !u.disabledAt } });
                  router.refresh();
                }}>{u.disabledAt ? "Enable" : "Disable"}</Button>
              ) : null}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add user">
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          try { await api("/users", { body: form }); setOpen(false); setForm({ name: "", email: "", password: "", role: "member" }); router.refresh(); } catch (err) { setError(errMsg(err)); }
        }}>
          <ErrorText>{error}</ErrorText>
          <Field label="Name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><Input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Temporary password (10+ characters)"><Input required minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Field label="Role">
            <Select className="w-full" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="member">Member (writes drafts, can&apos;t approve)</option>
              <option value="admin">Admin</option>
            </Select>
          </Field>
          <div className="flex justify-end"><Button>Add</Button></div>
        </form>
      </Dialog>
    </Card>
  );
}

type KeyRow = { id: string; name: string; prefix: string; scopes: string[]; role: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string };

export function ApiKeysSection({ keys }: { keys: KeyRow[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Claude");
  const [scopes, setScopes] = useState<string[]>(["read", "write"]);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState("");
  return (
    <Card>
      <CardHeader title="API keys (Claude and scripts)" action={<Button size="sm" variant="outline" onClick={() => { setCreated(null); setOpen(true); }}><Plus className="h-3.5 w-3.5" /> New key</Button>} />
      <p className="px-4 pt-3 text-xs text-muted-foreground">Claude&apos;s keys act with role &quot;claude&quot;: it can read, edit leads and write drafts, but it can never approve or send. Give it read + write. The send scope only lets it request sends, which still need your approval.</p>
      {keys.length === 0 ? <Empty>No keys.</Empty> : (
        <Table className="mt-2">
          <thead><tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Last used</th><th></th></tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id} className={k.revokedAt ? "opacity-50" : ""}>
                <td>{k.name} <span className="text-xs text-muted-foreground">({k.role})</span></td>
                <td className="font-mono text-xs">{k.prefix}…</td>
                <td>{k.scopes.join(", ")}</td>
                <td className="text-xs">{k.lastUsedAt ? fmtDate(k.lastUsedAt, true) : "never"}</td>
                <td>{k.revokedAt ? "revoked" : (
                  <Button size="sm" variant="ghost" onClick={async () => {
                    if (!confirm(`Revoke ${k.name}? Anything using it stops working immediately.`)) return;
                    await api(`/api-keys/${k.id}`, { method: "DELETE" });
                    router.refresh();
                  }}>Revoke</Button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Dialog open={open} onClose={() => { setOpen(false); router.refresh(); }} title="New API key">
        {created ? (
          <div className="space-y-3">
            <p className="text-sm">Copy this key now. It won&apos;t be shown again.</p>
            <div className="flex gap-2">
              <Input readOnly value={created} className="font-mono text-xs" />
              <Button variant="outline" onClick={() => navigator.clipboard.writeText(created)}><Copy className="h-4 w-4" /></Button>
            </div>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try { const r = await api<{ key: string }>("/api-keys", { body: { name, scopes, role: "claude" } }); setCreated(r.key); } catch (err) { setError(errMsg(err)); }
          }}>
            <ErrorText>{error}</ErrorText>
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <div className="flex gap-4 text-sm">
              {["read", "write", "send"].map((s) => (
                <label key={s} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} /> {s}
                </label>
              ))}
            </div>
            <div className="flex justify-end"><Button>Create key</Button></div>
          </form>
        )}
      </Dialog>
    </Card>
  );
}
