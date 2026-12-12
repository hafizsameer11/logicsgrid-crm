import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";

export interface ImapConfig {
  host: string;
  port: number;
  username: string;
  password: string;
}

function client(cfg: ImapConfig) {
  return new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 993,
    auth: { user: cfg.username, pass: cfg.password },
    logger: false,
    socketTimeout: 60_000,
  });
}

export async function verifyImap(cfg: ImapConfig) {
  const c = client(cfg);
  await c.connect();
  await c.logout();
}

export interface Fetched {
  uid: number;
  parsed: ParsedMail;
}

/**
 * Fetch INBOX messages with UID above `sinceUid`. On the first sync (sinceUid 0)
 * only the last `firstSyncDays` days are read, so an old inbox isn't imported.
 */
export async function fetchNewMessages(cfg: ImapConfig, sinceUid: number, firstSyncDays = 7, limit = 200): Promise<{ messages: Fetched[]; maxUid: number }> {
  const c = client(cfg);
  await c.connect();
  const lock = await c.getMailboxLock("INBOX");
  const out: Fetched[] = [];
  let maxUid = sinceUid;
  try {
    const query = sinceUid > 0 ? { uid: `${sinceUid + 1}:*` } : { since: new Date(Date.now() - firstSyncDays * 86_400_000) };
    const uids = ((await c.search(query, { uid: true })) || []).filter((u) => u > sinceUid).sort((a, b) => a - b).slice(0, limit);
    if (uids.length) {
      for await (const msg of c.fetch(uids.join(","), { uid: true, source: true }, { uid: true })) {
        if (!msg.source) continue;
        out.push({ uid: msg.uid, parsed: await simpleParser(msg.source) });
        maxUid = Math.max(maxUid, msg.uid);
      }
    }
    if (!uids.length && sinceUid === 0) {
      // nothing recent: remember the current top UID so we start from here
      const status = await c.status("INBOX", { uidNext: true });
      if (status) maxUid = Math.max(0, (status.uidNext ?? 1) - 1);
    }
  } finally {
    lock.release();
    await c.logout().catch(() => undefined);
  }
  return { messages: out, maxUid };
}
