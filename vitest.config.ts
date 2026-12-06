import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "fixtures/*/test/**/*.test.ts",
      "providers/*/test/**/*.test.ts",
      "categories/*/test/**/*.test.ts",
    ],
  },
});
