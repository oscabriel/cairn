import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./tools/vitest-tmpdir.ts"],
    include: [
      "plugins/claude/bridge-test/**/*.test.ts",
      "tools/oxlint/**/*.test.ts",
    ],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
