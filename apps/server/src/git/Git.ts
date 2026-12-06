import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const SAFE_GIT_OPTIONS: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
];

export const DEFAULT_GIT_TIMEOUT = Duration.seconds(60);

const STDERR_TAIL_CHARS = 2000;

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  message: Schema.String,
  operation: Schema.String,
  cwd: Schema.String,
  subcommand: Schema.String,
  reason: Schema.Literals(["spawn_failed", "timeout", "exit_nonzero"]),
  exitCode: Schema.OptionFromNullOr(Schema.Int),
  stderr: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitRunOptions {
  readonly timeout: Duration.Input;
  readonly env: Readonly<Record<string, string>>;
}

export const GIT_DEFAULTS: GitRunOptions = {
  timeout: DEFAULT_GIT_TIMEOUT,
  env: {},
};

const subcommandOf = (args: ReadonlyArray<string>) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";

    if (arg === "-c" || arg === "-C") {
      index += 1;
    } else if (!arg.startsWith("-")) {
      return arg;
    }
  }

  return "git";
};

const URL_USER_INFO = /\b(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/giu;

export const redactUrls = (text: string) =>
  text.replaceAll(URL_USER_INFO, "$<scheme>***@");

const tail = (text: string) =>
  redactUrls(
    text.length <= STDERR_TAIL_CHARS ? text : text.slice(-STDERR_TAIL_CHARS)
  );

const childEnv = (extra: Readonly<Record<string, string>>) => ({
  ...Object.fromEntries(
    Object.keys(process.env)
      .filter((name) => name.startsWith("CAIRN_"))
      .map((name) => [name, undefined])
  ),
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
  ...extra,
});

export class Git extends Context.Service<
  Git,
  {
    run(
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>
    ): Effect.Effect<GitResult, GitError>;
    runWith(
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>,
      options: GitRunOptions
    ): Effect.Effect<GitResult, GitError>;
    stdout(
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>
    ): Effect.Effect<string, GitError>;
    stdoutWith(
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>,
      options: GitRunOptions
    ): Effect.Effect<string, GitError>;
  }
>()("cairn/server/git/Git") {
  static readonly layerNoDeps = Layer.effect(
    Git,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const runWith = Effect.fn("Git.run")(function* (
        operation: string,
        cwd: string,
        args: ReadonlyArray<string>,
        options: GitRunOptions
      ) {
        const subcommand = subcommandOf(args);
        const { timeout } = options;

        yield* Effect.annotateCurrentSpan({ operation, subcommand });

        const failure = (
          reason: GitError["reason"],
          message: string,
          cause?: unknown
        ) =>
          new GitError({
            message,
            operation,
            cwd,
            subcommand,
            reason,
            exitCode: Option.none(),
            stderr: "",
            cause,
          });

        const command = ChildProcess.make(
          "git",
          [...SAFE_GIT_OPTIONS, ...args],
          {
            cwd,
            env: childEnv(options.env),
            extendEnv: true,
            stdin: "ignore",
          }
        );

        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(command);

            const [stdout, stderr] = yield* Effect.all(
              [
                Stream.mkString(Stream.decodeText(handle.stdout)),
                Stream.mkString(Stream.decodeText(handle.stderr)),
              ],
              { concurrency: 2 }
            );

            const exitCode = yield* handle.exitCode;

            return { exitCode: Number(exitCode), stdout, stderr };
          })
        ).pipe(
          Effect.mapError((cause) =>
            failure(
              "spawn_failed",
              `${operation} could not run git ${subcommand} in ${cwd}: ${cause.message}. Check that git is installed and the folder exists.`,
              cause
            )
          ),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                failure(
                  "timeout",
                  `${operation} stopped git ${subcommand} in ${cwd} after ${Duration.format(Duration.fromInputUnsafe(timeout))}. Nothing after it ran; retry, or check the repository for a lock or a slow remote.`
                )
              ),
          })
        );

        return result;
      });

      const stdoutWith = Effect.fn("Git.stdout")(function* (
        operation: string,
        cwd: string,
        args: ReadonlyArray<string>,
        options: GitRunOptions
      ) {
        const result = yield* runWith(operation, cwd, args, options);

        if (result.exitCode !== 0) {
          const subcommand = subcommandOf(args);
          const detail = tail(result.stderr).trim();

          return yield* new GitError({
            message: `${operation} failed: git ${subcommand} exited ${String(result.exitCode)} in ${cwd}${detail === "" ? "." : `: ${detail}`}`,
            operation,
            cwd,
            subcommand,
            reason: "exit_nonzero",
            exitCode: Option.some(result.exitCode),
            stderr: tail(result.stderr),
          });
        }

        return result.stdout;
      });

      return Git.of({
        run: (operation, cwd, args) =>
          runWith(operation, cwd, args, GIT_DEFAULTS),
        runWith,
        stdout: (operation, cwd, args) =>
          stdoutWith(operation, cwd, args, GIT_DEFAULTS),
        stdoutWith,
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );
}
