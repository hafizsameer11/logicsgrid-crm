import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { Rendered } from "./render";

export interface OutgoingMail {
  from: { name?: string | null; address: string };
  to: string;
  rendered: Rendered;
  subjectPrefix?: string;
}

function mailOptions(m: OutgoingMail) {
  return {
    from: m.from.name ? { name: m.from.name, address: m.from.address } : m.from.address,
    to: m.to,
    subject: `${m.subjectPrefix ?? ""}${m.rendered.subject}`,
    // nodemailer emits multipart/alternative with text first, then html, both UTF-8
    text: m.rendered.text,
    html: m.rendered.html,
    headers: m.rendered.headers,
    textEncoding: "quoted-printable" as const,
  };
}

/** The raw RFC 5322 message, for inspection and tests. */
export async function buildMime(m: OutgoingMail): Promise<string> {
  const composer = new MailComposer(mailOptions(m));
  const buf: Buffer = await new Promise((resolve, reject) =>
    composer.compile().build((err, msg) => (err ? reject(err) : resolve(msg))),
  );
  return buf.toString("utf8");
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
}

export interface SendResult {
  messageId: string;
  accepted: unknown[];
  rejected: unknown[];
}

function transportFor(cfg: SmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.username, pass: cfg.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

type Sender = (cfg: SmtpConfig, m: OutgoingMail & { messageId?: string }) => Promise<SendResult>;

const smtpSender: Sender = async (cfg, m) => {
  const info = await transportFor(cfg).sendMail({ ...mailOptions(m), messageId: m.messageId });
  return { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected };
};

let sender: Sender = smtpSender;

/** Tests swap the SMTP transport for a fake. */
export function setSender(s: Sender | null) {
  sender = s ?? smtpSender;
}

export async function sendViaSmtp(cfg: SmtpConfig, m: OutgoingMail & { messageId?: string }) {
  return sender(cfg, m);
}

export async function verifySmtp(cfg: SmtpConfig) {
  await transportFor(cfg).verify();
}

/** A permanent recipient failure (bad address) rather than a temporary one. */
export function isHardBounce(err: unknown) {
  const e = err as { responseCode?: number; code?: string; message?: string };
  if (e?.responseCode && e.responseCode >= 550 && e.responseCode <= 554) return /user|mailbox|recipient|address|exist|unknown|invalid/i.test(e.message ?? "");
  return e?.code === "EENVELOPE" && /recipient/i.test(e.message ?? "");
}
