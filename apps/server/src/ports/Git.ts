import { Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

const runGit = (inheritsEnv: boolean) =>
  Effect.fn("Git.run")(function* (cwd: string, args: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make("git", [...args], {
        cwd,
        env: GIT_ENV,
        extendEnv: inheritsEnv,
        stdin: "ignore",
      })
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: 2 }
    );
    const exitCode = yield* handle.exitCode;

    return { exitCode: Number(exitCode), stdout, stderr } satisfies GitResult;
  }, Effect.scoped);

export const git = runGit(false);

export const gitAsUser = runGit(true);

export const gitOk = (result: GitResult): boolean => result.exitCode === 0;

export const firstLine = (text: string): string =>
  text.split("\n", 1)[0]?.trim() ?? "";

const FATAL = /^(?:fatal|error): /iu;

export const failureLine = (result: GitResult): string => {
  const lines = result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  return (lines.findLast((line) => FATAL.test(line)) ?? lines.at(-1) ?? "")
    .replace(FATAL, "")
    .trim();
};
