import { Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

export const git = Effect.fn("Git.run")(function* (
  cwd: string,
  args: ReadonlyArray<string>
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make("git", [...args], {
      cwd,
      env: GIT_ENV,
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

export const gitOk = (result: GitResult): boolean => result.exitCode === 0;

export const firstLine = (text: string): string =>
  text.split("\n", 1)[0]?.trim() ?? "";
