import { defineConfig } from "vitest/config";

/** Pure tests that need no database: pnpm --filter @crm/core test:unit */
export default defineConfig({
  test: {
    include: ["test/unit.test.ts", "test/scheduling.unit.test.ts"],
    env: { ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") },
  },
});
