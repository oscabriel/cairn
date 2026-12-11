import { Effect, Fiber, Option, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CappedGitResult {
  readonly exitCode: Option.Option<number>;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export interface GitEnvironment {
  readonly env: Readonly<Record<string, string>>;
  readonly extendEnv: boolean;
}

export const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
};

const spawnGit = Effect.fnUntraced(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  environment: GitEnvironment
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* spawner.spawn(
    ChildProcess.make("git", [...args], {
      cwd,
      env: { ...environment.env },
      extendEnv: environment.extendEnv,
      stdin: "ignore",
    })
  );
});

export const runGit = Effect.fn("Git.run")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  environment: GitEnvironment
) {
  const handle = yield* spawnGit(cwd, args, environment);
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

interface ReadSoFar {
  readonly size: number;
  readonly chunk: Uint8Array;
}

const joined = (chunks: ReadonlyArray<Uint8Array>, limit: number): string => {
  const bytes = new Uint8Array(
    Math.min(
      limit,
      chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    )
  );
  let at = 0;

  for (const chunk of chunks) {
    if (at >= bytes.length) {
      break;
    }

    const part = chunk.subarray(0, bytes.length - at);

    bytes.set(part, at);
    at += part.length;
  }

  return new TextDecoder().decode(bytes);
};

export const runGitCapped = Effect.fn("Git.runCapped")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  environment: GitEnvironment,
  limitBytes: number
) {
  const handle = yield* spawnGit(cwd, args, environment);
  const stderr = yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.forkScoped
  );
  const read = yield* handle.stdout.pipe(
    Stream.scan(
      (): ReadSoFar => ({ size: 0, chunk: new Uint8Array(0) }),
      (held, chunk): ReadSoFar => ({ size: held.size + chunk.length, chunk })
    ),
    Stream.takeUntil((held) => held.size > limitBytes),
    Stream.runCollect
  );
  const stdout = joined(
    read.map((held) => held.chunk),
    limitBytes
  );
  const truncated = (read.at(-1)?.size ?? 0) > limitBytes;

  if (truncated) {
    return {
      exitCode: Option.none(),
      stdout,
      stderr: "",
      truncated,
    } satisfies CappedGitResult;
  }

  const exitCode = yield* handle.exitCode;

  return {
    exitCode: Option.some(Number(exitCode)),
    stdout,
    stderr: yield* Fiber.join(stderr).pipe(Effect.orElseSucceed(() => "")),
    truncated,
  } satisfies CappedGitResult;
}, Effect.scoped);

export const git = (cwd: string, args: ReadonlyArray<string>) =>
  runGit(cwd, args, { env: GIT_ENV, extendEnv: false });

export const gitAsUser = (cwd: string, args: ReadonlyArray<string>) =>
  runGit(cwd, args, { env: GIT_ENV, extendEnv: true });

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
