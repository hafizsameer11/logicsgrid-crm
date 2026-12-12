import { describe, expect, it } from "vitest";
import { base32Encode, decrypt, encrypt, totpCode, verifyTotp } from "../src/crypto";
import { applyMerge } from "../src/email/merge";
import { renderEmail, verifyUnsubscribeToken, unsubscribeToken } from "../src/email/render";
import { runStaticChecks, hasErrors } from "../src/email/checks";
import { buildMime } from "../src/email/mailer";
import { normalizeDomain } from "../src/validation";
import { settingsSchema } from "../src/services/settings";

const settings = settingsSchema.parse({ businessName: "LogicsGrid", businessAddress: "1 Test St, London", publicBaseUrl: "https://crm.test" });
const contact = { id: "c1", firstName: "Amelia", lastName: null, email: "amelia@x.example", company: { name: "Northlight", domain: "x.example" } };

describe("crypto", () => {
  it("round-trips AES-256-GCM and rejects tampering", () => {
    const enc = encrypt("hunter2");
    expect(enc).not.toContain("hunter2");
    expect(decrypt(enc)).toBe("hunter2");
    const parts = enc.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decrypt(parts.join(":"))).toThrow();
  });
  it("matches the RFC 6238 TOTP test vector", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(totpCode(secret, 59_000)).toBe("287082");
    expect(totpCode(secret, 1111111109_000)).toBe("081804");
    expect(verifyTotp(secret, "287082", 59_000)).toBe(true);
    expect(verifyTotp(secret, "000000", 59_000)).toBe(false);
  });
});

describe("domains", () => {
  it("normalises urls, emails and www", () => {
    expect(normalizeDomain("https://www.Studio.co.uk/about?x=1")).toBe("studio.co.uk");
    expect(normalizeDomain("jo@agency.com")).toBe("agency.com");
    expect(normalizeDomain("agency.com.")).toBe("agency.com");
  });
});

describe("merge fields", () => {
  it("fills values, uses fallbacks and reports missing/unknown", () => {
    const r = applyMerge("Hi {{first_name|there}} at {{company}} {{city}} {{bogus}}", { first_name: "", company: "Acme", city: null });
    expect(r.output).toBe("Hi there at Acme  ");
    expect(r.missing.sort()).toEqual(["bogus", "city"]);
    expect(r.unknown).toEqual(["bogus"]);
  });
  it("escapes HTML in merged values", () => {
    expect(applyMerge("{{company}}", { company: "<b>x</b>" }, { html: true }).output).toBe("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("render + checks", () => {
  it("adds the compliance footer and one-click unsubscribe headers to cold email", () => {
    const r = renderEmail({ subject: "Hi {{first_name}}", bodyHtml: "Hello {{company}}", mode: "plain", isCold: true, contact, settings });
    expect(r.subject).toBe("Hi Amelia");
    expect(r.html).toContain("1 Test St, London");
    expect(r.html).toContain("https://crm.test/u/");
    expect(r.headers["List-Unsubscribe"]).toContain("https://crm.test/api/unsubscribe/");
    expect(r.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(r.text).toContain("Hello Northlight");
    expect(r.html).not.toMatch(/<img/);
    expect(verifyUnsubscribeToken(unsubscribeToken("c1"))).toBe("c1");
    expect(verifyUnsubscribeToken(unsubscribeToken("c1") + "x")).toBeNull();
  });
  it("flags a missing business address as an error", () => {
    const r = renderEmail({ subject: "s", bodyHtml: "b", mode: "plain", isCold: true, contact, settings: { ...settings, businessAddress: "" } });
    const checks = runStaticChecks(r, { email: contact.email, unsubscribed: false, emailStatus: "valid" }, { isCold: true, hasMailbox: true });
    expect(checks.find((c) => c.id === "unsubscribe")?.level).toBe("error");
  });
  it("blocks unsubscribed and bounced recipients, warns on spam words and links", () => {
    const r = renderEmail({
      subject: "Act now",
      bodyHtml: '<p>Click here <a href="https://a.example">a</a> <a href="https://b.example">b</a> <a href="https://c.example">c</a> <a href="https://d.example">d</a> <a href="javascript:x">e</a></p>',
      mode: "rich", isCold: true, contact, settings,
    });
    const unsub = runStaticChecks(r, { email: "a@b.c", unsubscribed: true, emailStatus: "valid" }, { isCold: true, hasMailbox: true });
    expect(hasErrors(unsub)).toBe(true);
    const bounced = runStaticChecks(r, { email: "a@b.c", unsubscribed: false, emailStatus: "bounced" }, { isCold: true, hasMailbox: true });
    expect(bounced.find((c) => c.id === "recipient")?.level).toBe("error");
    expect(unsub.find((c) => c.id === "spam_words")?.level).toBe("warning");
    expect(unsub.find((c) => c.id === "link_count")?.level).toBe("warning");
    expect(unsub.find((c) => c.id === "links_malformed")?.level).toBe("error");
  });
});

describe("MIME", () => {
  it("builds multipart/alternative UTF-8 with threading and unsubscribe headers", async () => {
    const r = renderEmail({
      subject: "Café {{company}}", bodyHtml: "<p>Hi</p>", mode: "rich", isCold: true, contact, settings,
      inReplyTo: { messageIdHeader: "<abc@x>", references: "<root@x>" },
    });
    const mime = await buildMime({ from: { name: "Hafiz", address: "hafiz@logicsgrid.example" }, to: contact.email!, rendered: r });
    expect(mime).toMatch(/Content-Type: multipart\/alternative/i);
    expect(mime).toMatch(/Content-Type: text\/plain; charset=utf-8/i);
    expect(mime).toMatch(/Content-Type: text\/html; charset=utf-8/i);
    expect(mime).toMatch(/List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
    expect(mime).toMatch(/In-Reply-To: <abc@x>/);
    expect(mime).toMatch(/References: <root@x> <abc@x>/);
  });
});
