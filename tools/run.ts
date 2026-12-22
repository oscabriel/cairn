import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";

export const root = path.join(import.meta.dirname, "..");

const bin = path.join(root, "node_modules", ".bin");

export interface Step {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface StepResult extends Step {
  readonly code: number;
  readonly output: string;
}

export const run = async (step: Step): Promise<StepResult> => {
  const child = spawn(step.command, step.args, {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const chunks: Array<Buffer> = [];

  const collect = (chunk: Buffer) => {
    chunks.push(chunk);
  };

  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  try {
    await once(child, "close");

    return {
      ...step,
      code: child.exitCode ?? 1,
      output: Buffer.concat(chunks).toString(),
    };
  } catch (error) {
    return {
      ...step,
      code: 1,
      output: `${step.command}: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
};
