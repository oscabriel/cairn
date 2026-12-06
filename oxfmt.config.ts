import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

const ultraciteIgnores = ultracite.ignorePatterns ?? [];

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...ultraciteIgnores,
    ".agents/**",
    ".claude/**",
    "pnpm-lock.yaml",
  ],
});
