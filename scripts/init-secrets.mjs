// Runs once per deploy before anything else. On the first deploy it creates
// the database password and app keys and stores them in the "secrets" volume,
// so nobody has to type them anywhere. Values given as environment variables
// are used instead of generated ones, but only the first time: after that the
// stored file wins, because changing them would lock you out of the database
// and make saved mailbox passwords unreadable.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";

const dir = process.env.SECRETS_DIR || "/secrets";
const file = `${dir}/app.env`;

const generators = {
  POSTGRES_PASSWORD: () => randomBytes(24).toString("hex"),
  ENCRYPTION_KEY: () => randomBytes(32).toString("base64"),
  UNSUBSCRIBE_SECRET: () => randomBytes(32).toString("base64"),
};

const stored = {};
if (existsSync(file)) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) stored[line.slice(0, i)] = line.slice(i + 1);
  }
}

let created = [];
for (const [k, gen] of Object.entries(generators)) {
  if (stored[k]) continue;
  stored[k] = process.env[k] || gen();
  created.push(k);
}

writeFileSync(file, Object.entries(stored).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
chmodSync(file, 0o600);
// Postgres reads its password from this file (POSTGRES_PASSWORD_FILE).
writeFileSync(`${dir}/pg_password`, stored.POSTGRES_PASSWORD);
chmodSync(`${dir}/pg_password`, 0o644);

console.log(created.length ? `Secrets created: ${created.join(", ")}` : "Secrets already set; nothing changed");
