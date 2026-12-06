import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { TaskRuntime } from "@earendil-works/pi-durable";
import { Option } from "effect";

import { threadProcessEnv } from "../brain/Arms.ts";

export const TAIL_LIMIT = 4000;

const SHA_TIMEOUT_SEC = 10;

export interface CommandToRun {
  readonly argv: ReadonlyArray<string>;
  readonly timeoutSec: number;
}

export interface CommandRan {
  readonly exit: number | null;
  readonly tail: string;
  readonly sha: Option.Option<string>;
  readonly note: Option.Option<string>;
}

export type CommandRunner = Pick<
  TaskRuntime<unknown, unknown, unknown, object>,
  "agent" | "env"
>;

export const tailOf = (text: string, limit: number): string =>
  text.length > limit ? text.slice(-limit) : text;

export const argvText = (argv: ReadonlyArray<string>): string => argv.join(" ");

export const runCommand = async (
  runtime: CommandRunner,
  command: CommandToRun,
  context: ChordContext
): Promise<Option.Option<CommandRan>> => {
  const agent = await runtime.agent(context);
  const env = await runtime.env(context);

  if (env === undefined || agent.cwd === undefined) {
    return Option.none();
  }

  const processEnv = threadProcessEnv(process.env);

  let output = "";

  const result = await env.exec(
    command.argv,
    {
      cwd: agent.cwd,
      env: processEnv,
      inheritEnv: false,
      timeout: command.timeoutSec,
      onOutput: (text) => {
        output = tailOf(output + text, TAIL_LIMIT);
      },
    },
    context
  );

  if (!result.ok && result.error.code === "aborted") {
    throw result.error;
  }

  let head = "";

  const sha = await env.exec(
    ["git", "rev-parse", "HEAD"],
    {
      cwd: agent.cwd,
      env: processEnv,
      inheritEnv: false,
      timeout: SHA_TIMEOUT_SEC,
      onOutput: (text, _context, info) => {
        if (info.stream === "stdout") {
          head += text;
        }
      },
    },
    context
  );

  const headSha = Option.filter(Option.some(head.trim()), (found) =>
    sha.ok && sha.value.exitCode === 0 ? /^[0-9a-f]{7,64}$/u.test(found) : false
  );

  if (result.ok) {
    return Option.some({
      exit: result.value.exitCode,
      tail: output,
      sha: headSha,
      note: Option.none(),
    });
  }

  return Option.some({
    exit: null,
    tail: output,
    sha: headSha,
    note: Option.some(
      result.error.code === "timeout"
        ? `timed out after ${String(command.timeoutSec)} s`
        : `${argvText(command.argv)} could not run: ${result.error.message}`
    ),
  });
};
