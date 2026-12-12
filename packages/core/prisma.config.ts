import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// Prisma commands run from packages/core; the .env lives at the repo root. Real env vars win.
config({ path: path.resolve(process.cwd(), "../../.env") });

export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
  migrations: { seed: "tsx prisma/seed.ts" },
});
