import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

const ultraciteIgnores = ultracite.ignorePatterns ?? [];

// oxfmt has no `extends`: an `extends` key is silently ignored, so spread.
export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...ultraciteIgnores,
    ".agents/**",
    ".claude/**",
    "tools/oxlint/anti-slop/**",
    "pnpm-lock.yaml",
  ],
});
