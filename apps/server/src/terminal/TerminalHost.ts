import type { TerminalSize } from "@cairn/terminal/TerminalFrames";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import type { Cause, Scope } from "effect";

export const HANGUP_GRACE = Duration.seconds(2);

export const KILL_GRACE = Duration.seconds(1);

export const TerminalHostOperation = Schema.Literals([
  "load",
  "spawn",
  "write",
  "resize",
]);

export class TerminalHostError extends Schema.TaggedError<TerminalHostError>()(
  "TerminalHostError",
  {
    message: Schema.String,
    operation: TerminalHostOperation,
    cause: Schema.Defect(),
  }
) {}

export interface PtySpawn {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly size: TerminalSize;
}

export interface PtyExit {
  readonly exitCode: number;
  readonly signal: Option.Option<number>;
}

export interface PtyProcess {
  readonly pid: number;
  readonly output: Stream.Stream<string>;
  readonly exit: Effect.Effect<PtyExit>;
  write(data: string): Effect.Effect<void, TerminalHostError>;
  resize(size: TerminalSize): Effect.Effect<void, TerminalHostError>;
}

export class TerminalHost extends Context.Service<
  TerminalHost,
  {
    spawn(
      options: PtySpawn
    ): Effect.Effect<PtyProcess, TerminalHostError, Scope.Scope>;
  }
>()("cairn/server/terminal/TerminalHost") {
  static readonly layer = Layer.effect(
    TerminalHost,
    Effect.gen(function* () {
      const nodePty = yield* Effect.cached(
        Effect.tryPromise({
          try: async () => await import("node-pty"),
          catch: (cause) =>
            new TerminalHostError({
              message:
                "Loading node-pty's native module failed, so this brain cannot run terminals. Build it on the brain's host with pnpm rebuild node-pty, then restart the brain.",
              operation: "load",
              cause,
            }),
        })
      );

      const spawn = Effect.fn("TerminalHost.spawn")(function* (
        options: PtySpawn
      ) {
        const { spawn: spawnPty } = yield* nodePty;
        const output = yield* Queue.unbounded<string, Cause.Done>();
        const exited = yield* Deferred.make<PtyExit>();

        const pty = yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              const started = spawnPty(options.file, [...options.args], {
                name: "xterm-256color",
                cols: options.size.cols,
                rows: options.size.rows,
                cwd: options.cwd,
                env: { ...options.env },
              });
              const data = started.onData((chunk) => {
                Queue.offerUnsafe(output, chunk);
              });
              const exit = started.onExit((event) => {
                data.dispose();
                exit.dispose();
                Queue.endUnsafe(output);
                Deferred.doneUnsafe(
                  exited,
                  Effect.succeed({
                    exitCode: event.exitCode,
                    signal: Option.filter(
                      Option.fromUndefinedOr(event.signal),
                      (signal) => signal !== 0
                    ),
                  })
                );
              });

              return started;
            },
            catch: (cause) =>
              new TerminalHostError({
                message: `Starting a shell (${options.file}) failed. Check that the shell exists and the folder is readable, then open the terminal again.`,
                operation: "spawn",
                cause,
              }),
          }),
          (started) =>
            Effect.gen(function* () {
              if (yield* Deferred.isDone(exited)) {
                return;
              }

              const signal = (name: string) =>
                Effect.sync(() => {
                  if (!Deferred.isDoneUnsafe(exited)) {
                    started.kill(name);
                  }
                });

              yield* signal("SIGHUP");

              const hungUp = yield* Deferred.await(exited).pipe(
                Effect.timeoutOption(HANGUP_GRACE)
              );

              if (Option.isNone(hungUp)) {
                yield* signal("SIGKILL");
                yield* Deferred.await(exited).pipe(
                  Effect.timeoutOption(KILL_GRACE)
                );
              }
            })
        );

        const write = (data: string) =>
          Effect.try({
            try: () => {
              pty.write(data);
            },
            catch: (cause) =>
              new TerminalHostError({
                message: `Writing to the shell ${String(pty.pid)} failed. The shell may have exited; open the terminal again.`,
                operation: "write",
                cause,
              }),
          });

        const resize = (size: TerminalSize) =>
          Effect.try({
            try: () => {
              pty.resize(size.cols, size.rows);
            },
            catch: (cause) =>
              new TerminalHostError({
                message: `Resizing the shell ${String(pty.pid)} to ${String(size.cols)}x${String(size.rows)} failed. The shell may have exited; open the terminal again.`,
                operation: "resize",
                cause,
              }),
          });

        return {
          pid: pty.pid,
          output: Stream.fromQueue(output),
          exit: Deferred.await(exited),
          write,
          resize,
        } satisfies PtyProcess;
      });

      return TerminalHost.of({ spawn });
    })
  );
}
