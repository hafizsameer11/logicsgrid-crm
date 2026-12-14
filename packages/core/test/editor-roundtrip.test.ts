import { beforeEach, describe, expect, it } from "vitest";
import { reset, makeUsers } from "./helpers";
import { createLead } from "../src/services/leads";
import { createDraft, getDraft, updateDraft } from "../src/services/emails";
import { editorViewFor, hasCustomHtml } from "../src/email/html-mode";
import { renderEmail } from "../src/email/render";

const STYLED = `<style>.btn{background:#0f766e;color:#fff;padding:10px 18px;border-radius:6px}</style>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5"><tr><td align="center" style="padding:24px">
<p style="font-family:Arial,sans-serif;font-size:15px;color:#18181b">Hi {{firstName}},</p>
<p><span style="color:#0f766e;font-weight:600">{{customLine}}</span></p>
<a class="btn" href="https://logicsgrid.org/call" style="display:inline-block;text-decoration:none">Book a 15-min call</a>
</td></tr></table>`;

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await reset();
  u = await makeUsers();
});

describe("editing a styled draft keeps its HTML", () => {
  it("opens styled HTML in the HTML view, never the visual editor that strips it", () => {
    expect(hasCustomHtml(STYLED)).toBe(true);
    expect(editorViewFor("rich", STYLED)).toBe("html");
    expect(editorViewFor("rich", "<p>Hi <strong>there</strong>, <a href=\"https://x.example\">link</a></p>")).toBe("rich");
    expect(editorViewFor("plain", STYLED)).toBe("plain");
  });

  it("load, save unchanged, load again: the HTML is identical, byte for byte", async () => {
    const r = await createLead(u.adminA, { company: { name: "Spark", domain: "spark.example" }, contact: { firstName: "Cesar", email: "cesar@spark.example" } });
    const d = await createDraft(u.adminA, { contactId: r.contact!.id, subject: "Dev capacity", bodyHtml: STYLED, mode: "rich" });
    // what the editor page does: open the draft, keep the body it was given (HTML view), save it back
    const opened = await getDraft(u.adminA, d.id);
    expect(editorViewFor(opened.mode, opened.bodyHtml)).toBe("html");
    await updateDraft(u.adminA, d.id, { subject: opened.subject, bodyHtml: opened.bodyHtml, mode: opened.mode, isCold: opened.isCold, mailboxId: opened.mailboxId, templateId: opened.templateId });
    const again = await getDraft(u.adminA, d.id);
    expect(again.bodyHtml).toBe(STYLED);
    // and it still renders with its design: tables, inline styles and the class-based button
    const html = renderEmail({
      subject: again.subject, mode: "rich", isCold: false, bodyHtml: again.bodyHtml, mailbox: null,
      contact: { id: "c1", firstName: "Cesar", customLine: "Loved the Kite rebrand." } as never,
      settings: { businessName: "X", businessAddress: "", unsubscribeText: "", unsubscribeMailto: "", publicBaseUrl: "https://x", defaultTimezone: "UTC" } as never,
    }).innerHtml;
    expect(html).toContain("<table");
    expect(html).toContain("background:#f4f4f5");
    expect(html).toContain("Hi Cesar,");
    expect(html).toContain("Loved the Kite rebrand.");
    expect(html).toMatch(/<a class="btn"[^>]*background: #0f766e/);
  });
});
