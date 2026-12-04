import { defineConfig } from "vitest/config";

/** Integration tests: need Postgres (infra/compose.yaml), Anvil and built contracts (forge build). */
export default defineConfig({
  test: {
    include: ["apps/*/test-integration/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
