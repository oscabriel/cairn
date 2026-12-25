import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { holdLock, MACHINE_CHECK_LOCK } from "./check-lock.ts";
import { testSlack } from "./test-slack.ts";

const root = path.join(import.meta.dirname, "..");

const bin = path.join(root, "node_modules", ".bin");

const verbose = process.env.VERBOSE === "1";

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

const slack = testSlack();

interface Step {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

const steps: ReadonlyArray<Step> = [
  { name: "fmt", command: "oxfmt", args: ["--check"] },
  { name: "lint", command: "oxlint", args: [] },
  { name: "typecheck", command: "pnpm", args: ["typecheck"] },
  { name: "test", command: "pnpm", args: ["test"] },
];

interface StepResult {
  readonly code: number;
  readonly output: string;
}

const runStep = async (step: Step): Promise<StepResult> => {
  const child = spawn(step.command, step.args, {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    },
    stdio: verbose ? "inherit" : ["ignore", "pipe", "pipe"],
  });

  const chunks: Array<Buffer> = [];

  const collect = (chunk: Buffer) => {
    chunks.push(chunk);
  };

  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);

  try {
    await once(child, "close");

    return {
      code: child.exitCode ?? 1,
      output: Buffer.concat(chunks).toString(),
    };
  } catch (error) {
    return {
      code: 1,
      output: `${step.command}: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
};

const testCount = (output: string): string | undefined => {
  const match = /^\s*Tests\s.*?(?<passed>\d+) passed/mu.exec(
    stripVTControlCharacters(output)
  );

  return match?.groups?.passed === undefined
    ? undefined
    : Number(match.groups.passed).toLocaleString("en-US");
};

const seconds = (since: number) =>
  Math.round((performance.now() - since) / 1000);

const started = performance.now();

const runFrom = async (
  index: number,
  ran: ReadonlyArray<string>
): Promise<ReadonlyArray<string>> => {
  const step = steps[index];

  if (step === undefined) {
    return ran;
  }

  const result = await runStep(step);

  if (result.code !== 0) {
    process.stderr.write(result.output);
    process.stderr.write(
      `check: ${step.name} failed with exit ${result.code} after ${seconds(started)} s (test slack ${slack})\n`
    );
    process.exit(result.code);
  }

  const count = step.name === "test" ? testCount(result.output) : undefined;

  return await runFrom(index + 1, [
    ...ran,
    count === undefined ? step.name : `${count} tests`,
  ]);
};

const ran = await runFrom(0, []);

const slackNote = slack > 1 ? `, test slack ${slack}` : "";

console.log(
  `check: ok in ${seconds(started)} s (${ran.join(", ")}${slackNote})`
);
