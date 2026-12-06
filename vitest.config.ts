import { readdirSync } from "node:fs";
import path from "node:path";

import { configDefaults, defineConfig } from "vitest/config";

import { testSlack } from "./tools/test-slack.ts";

const slack = testSlack();

const deadlines = {
  testTimeout: 15_000 * slack,
  hookTimeout: 30_000 * slack,
};

const SLOW = [
  "apps/server/src/brain/ThreadWindow.test.ts",
  "apps/server/src/brain/ThreadWireWorkflows.test.ts",
];

const alone = {
  maxWorkers: 1,
  isolate: false,
  sequence: { groupOrder: 1 },
};

const under = (root: string, paths: ReadonlyArray<string>) =>
  paths.flatMap((file) =>
    file.startsWith(`${root}/`) ? [path.relative(root, file)] : []
  );

const nodeProject = (root: string) => ({
  test: {
    name: path.basename(root),
    root,
    exclude: [...configDefaults.exclude, ...under(root, SLOW)],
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
          exclude: [...configDefaults.exclude, ...SLOW],
        },
      },
      {
        test: { name: "slow", include: SLOW, ...alone },
      },
    ],
  },
});
