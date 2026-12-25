import { holdLock, MACHINE_CHECK_LOCK } from "./check-lock.ts";
import type { Step } from "./run.ts";
import { run } from "./run.ts";

try {
  await holdLock(MACHINE_CHECK_LOCK, () => {
    process.stderr.write(
      `check: waiting for another check on this machine (${MACHINE_CHECK_LOCK})\n`
    );
  });
} catch (error) {
  process.stderr.write(
    `check: running without the machine lock: ${error instanceof Error ? error.message : String(error)}\n`
  );
}

const steps: ReadonlyArray<Step> = [
  { name: "fmt", command: "oxfmt", args: ["--check"] },
  { name: "lint", command: "oxlint", args: [] },
  { name: "typecheck", command: "pnpm", args: ["typecheck"] },
  { name: "plugins", command: "pi-roam", args: ["plugin", "check", "plugins"] },
  { name: "test", command: "node", args: ["tools/test.ts"] },
];

const isWarned = (output: string): boolean => /\bwarning\b/iu.test(output);

const started = performance.now();

const results = await Promise.all(steps.map(run));

const failed = results.filter(
  ({ name, code, output }) =>
    code !== 0 || (name === "plugins" && isWarned(output))
);

for (const { name, output } of failed) {
  process.stdout.write(`${name} failed:\n${output}\n`);
}

const seconds = Math.round((performance.now() - started) / 1000);

const summary = results.find(({ name }) => name === "test")?.output.trim();

if (failed.length === 0) {
  process.stdout.write(`all checks passed, ${summary}, ${seconds}s\n`);
} else {
  process.exitCode = 1;
}
