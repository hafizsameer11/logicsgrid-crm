// Labels and colours shared by the Leads table and drawer (no "use client": safe on the server too).
export const LEAD_STAGE_ORDER = [
  "ready", "ready_risky", "needs_contact", "drafted", "awaiting_approval", "queued", "emailed", "in_sequence", "replied", "interested", "do_not_contact", "excluded",
] as const;

export const LEAD_STAGE_LABEL: Record<string, string> = {
  ready: "Ready", ready_risky: "Ready (catch-all)", needs_contact: "Needs contact", drafted: "Drafted", awaiting_approval: "Awaiting approval",
  queued: "Queued", emailed: "Emailed", in_sequence: "In sequence", replied: "Replied", interested: "Interested", do_not_contact: "Do not contact", excluded: "Excluded",
};

export type Tone = "default" | "blue" | "green" | "amber" | "red" | "purple";
export const LEAD_STAGE_TONE: Record<string, Tone> = {
  ready: "green", ready_risky: "amber", needs_contact: "default", drafted: "default", awaiting_approval: "amber", queued: "blue",
  emailed: "blue", in_sequence: "purple", replied: "purple", interested: "green", do_not_contact: "red", excluded: "default",
};

export const SIZE_BANDS = ["1-5", "6-10", "11-20", "21-50", "50+"] as const;

export function fitClass(score: number | null) {
  if (score === null || score === undefined) return "text-zinc-400";
  if (score >= 80) return "bg-primary-soft text-[#185a42]";
  if (score >= 60) return "bg-[#eef2f7] text-[#2f4a6d]";
  if (score >= 40) return "bg-[#fbf1e4] text-[#8a4b0b]";
  return "bg-zinc-100 text-zinc-600";
}

export type Lead = {
  id: string; name: string; domain: string | null; segment: string | null; country: string | null; city: string | null; size: string | null;
  fitScore: number | null; tags: string[]; source: string | null; linkedinUrl: string | null; contactCount: number; stage: string;
  excludedReason: string | null; flags: { bounced: boolean; notInterested: boolean };
  bestContact: { id: string; name: string | null; title: string | null; email: string | null; emailStatus: string | null; isDecisionMaker: boolean } | null;
  lastEmailedAt: string | null; nextSendAt: string | null; replies: number; followUp: { step: number; at: string | null; sequence: string | null } | null;
};
