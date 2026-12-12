import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import path from "node:path";

/** Applies migrations to the TEST database before the suite (tests truncate their own tables). Refuses to touch the main database. */
export default function setup() {
  const envFile = path.resolve(__dirname, "../../../.env");
  const fileEnv = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
  const url = process.env.TEST_DATABASE_URL || fileEnv.TEST_DATABASE_URL;
  if (!url) throw new Error("Set TEST_DATABASE_URL in .env (a throwaway database; it is wiped on every run)");
  if (url === fileEnv.DATABASE_URL) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
  execSync("npx prisma migrate deploy", {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    stdio: "pipe",
  });
}
