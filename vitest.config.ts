import { readdirSync } from "node:fs";
import path from "node:path";

import { configDefaults, defineConfig } from "vitest/config";

import { testSlack } from "./tools/test-slack.ts";

const slack = testSlack();

const deadlines = {
  testTimeout: 15_000 * slack,
  hookTimeout: 30_000 * slack,
};

const nodeProject = (root: string) => ({
  test: {
    name: path.basename(root),
    root,
    exclude: [...configDefaults.exclude],
  },
});

const WEB_CONFIG = "./apps/web/vitest.config.ts";

export default defineConfig({
  test: {
    passWithNoTests: true,
    globalSetup: ["./tools/vitest-tmpdir.ts"],
    ...deadlines,
    projects: [
      nodeProject("apps/server"),
      nodeProject("apps/cli"),
      ...readdirSync(path.join(import.meta.dirname, "packages")).map((name) =>
        nodeProject(path.join("packages", name))
      ),
      {
        extends: WEB_CONFIG,
        test: {
          name: "web",
          root: "apps/web",
          exclude: [...configDefaults.exclude],
          ...deadlines,
        },
      },
      {
        test: {
          name: "root",
          include: ["ops/**/*.test.ts", "tools/**/*.test.ts"],
          exclude: [...configDefaults.exclude],
        },
      },
    ],
  },
});
