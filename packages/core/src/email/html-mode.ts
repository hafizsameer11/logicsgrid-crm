// Pure helpers shared with the web editor (imported as @crm/core/email/html-mode, no server code).

/**
 * True when the HTML uses things the visual editor can't hold (inline styles, classes, tables, divs,
 * spans, images, <style>). Such a draft opens in the HTML view, so saving it keeps the HTML byte for byte.
 */
export function hasCustomHtml(html: string) {
  return /<(table|div|span|style|img|center|font|button|td|section|hr)\b|\s(style|class|bgcolor|align)\s*=/i.test(html);
}

export const STRIP_WARNING =
  "The visual editor can't keep this email's own styling (button colours, layout, fonts). Switching will remove it. Switch anyway?";

/** Which editor a saved body opens in. */
export function editorViewFor(mode: "rich" | "plain", html: string): "plain" | "rich" | "html" {
  if (mode === "plain") return "plain";
  return hasCustomHtml(html) ? "html" : "rich";
}
