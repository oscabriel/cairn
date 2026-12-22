import { globSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { Step } from "./run.ts";
import { root, run } from "./run.ts";

const asked = process.argv
  .slice(2)
  .map((name) => path.relative(root, path.resolve(name)));

const isAsked = (file: string): boolean =>
  asked.length === 0 ||
  asked.some((name) => file === name || file.startsWith(`${name}/`));

const tests = (pattern: string): ReadonlyArray<string> =>
  globSync(pattern, { cwd: root })
    .filter((file) => !file.includes("node_modules") && isAsked(file))
    .toSorted();

const vitest = [
  ...tests("plugins/claude/bridge-test/**/*.test.ts"),
  ...tests("tools/oxlint/**/*.test.ts"),
];

const plugins = tests("plugins/*/test/**/*.test.ts");

const pages = tests("plugins/*/test/**/*.test.tsx");

const nodeStep = (
  name: string,
  entry: "page" | "register",
  files: ReadonlyArray<string>
): ReadonlyArray<Step> =>
  files.length === 0
    ? []
    : [
        {
          name,
          command: "node",
          args: [
            "--disable-warning=ExperimentalWarning",
            "--import",
            `@earendil-works/pi-roam/v1/testing/${entry}`,
            "--test",
            ...(entry === "page" ? ["--test-force-exit"] : []),
            "--test-concurrency=4",
            "--test-timeout=60000",
            "--test-reporter=spec",
            ...files,
          ],
        },
      ];

const steps: ReadonlyArray<Step> = [
  ...(vitest.length === 0
    ? []
    : [{ name: "vitest", command: "vitest", args: ["run", ...vitest] }]),
  ...nodeStep("plugins", "register", plugins),
  ...nodeStep("pages", "page", pages),
];

const passed = (output: string): number => {
  const plain = stripVTControlCharacters(output);

  const count =
    /^\s*Tests\s.*?(?<count>\d+) passed/mu.exec(plain) ??
    /^ℹ pass (?<count>\d+)$/mu.exec(plain);

  return Number(count?.groups?.count ?? 0);
};

const results = await Promise.all(steps.map(run));

const failed = results.filter(({ code }) => code !== 0);

for (const { name, output } of failed) {
  process.stdout.write(`${name} tests failed:\n${output}\n`);
}

const total = results.reduce((sum, { output }) => sum + passed(output), 0);

process.stdout.write(`${total} tests passed\n`);

process.exitCode = failed.length > 0 || total === 0 ? 1 : 0;
