import { userInfo } from "node:os";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import { ThreadId } from "@cairn/domain/Ids";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type { Cause } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { DEFAULT_TERMINAL_SIZE, TerminalId } from "./TerminalFrames.ts";
import type {
  TerminalCloseReason,
  TerminalEnd,
  TerminalSize,
} from "./TerminalFrames.ts";
import { TerminalHost } from "./TerminalHost.ts";
import type { PtyProcess } from "./TerminalHost.ts";

export const MAX_TERMINAL_SESSIONS = 32;

export const SCROLLBACK_MAX_CHARS = 512 * 1024;

export const ATTACHMENT_BACKLOG_CHARS = 4 * 1024 * 1024;

export class TerminalBacklogLimit extends Context.Reference<number>(
  "cairn/server/terminal/TerminalSessions/TerminalBacklogLimit",
  { defaultValue: () => ATTACHMENT_BACKLOG_CHARS }
) {}

export const TERMINAL_IDLE_TIMEOUT = Duration.minutes(30);

export class TerminalIdleTimeout extends Context.Reference<Duration.Duration>(
  "cairn/server/terminal/TerminalSessions/TerminalIdleTimeout",
  { defaultValue: () => TERMINAL_IDLE_TIMEOUT }
) {}

export interface ShellCommand {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
}

const absolutePath = (candidate: Option.Option<string>) =>
  Option.filter(candidate, (shell) => shell.startsWith("/"));

export const loginShellOf = (
  env: Readonly<Record<string, string | undefined>>,
  accountShell: Option.Option<string>
): ShellCommand => ({
  file: Option.getOrElse(
    Option.orElse(absolutePath(Option.fromUndefinedOr(env.SHELL)), () =>
      absolutePath(accountShell)
    ),
    () => "/bin/sh"
  ),
  args: ["-l"],
});

const accountShell = (): Option.Option<string> =>
  Option.flatMap(
    Option.liftThrowable(() => userInfo().shell)(),
    Option.fromNullishOr
  );

export class TerminalShell extends Context.Reference<ShellCommand>(
  "cairn/server/terminal/TerminalSessions/TerminalShell",
  { defaultValue: () => loginShellOf(process.env, accountShell()) }
) {}

export const TerminalOpenRefusal = Schema.Literals([
  "ThreadMissing",
  "ThreadArchived",
  "NoFolder",
  "TooManyTerminals",
  "ShellFailed",
]);

export class TerminalOpenError extends Schema.TaggedError<TerminalOpenError>()(
  "TerminalOpenError",
  {
    message: Schema.String,
    reason: TerminalOpenRefusal,
    threadId: ThreadId,
    terminalId: TerminalId,
  }
) {}

export interface TerminalAttachment {
  readonly terminalId: TerminalId;
  readonly size: TerminalSize;
  readonly scrollback: string;
  readonly output: Stream.Stream<string>;
  readonly end: Effect.Effect<Option.Option<TerminalEnd>>;
  write(data: string): Effect.Effect<void>;
  resize(size: TerminalSize): Effect.Effect<void>;
  acknowledge(chars: number): Effect.Effect<void>;
}

interface Listener {
  readonly queue: Queue.Queue<string, Cause.Done>;
  unacknowledged: number;
}

interface Session {
  readonly threadId: ThreadId;
  readonly terminalId: TerminalId;
  readonly pty: PtyProcess;
  readonly scope: Scope.Closeable;
  readonly ended: Deferred.Deferred<TerminalEnd>;
  readonly listeners: Set<Listener>;
  readonly scrollback: Array<string>;
  scrollbackChars: number;
  size: TerminalSize;
  idle: Option.Option<Fiber.Fiber<void>>;
}

export const trimScrollback = (
  chunks: Array<string>,
  total: number,
  limit: number
): number => {
  let kept = total;

  while (kept > limit && chunks.length > 1) {
    kept -= chunks.shift()?.length ?? 0;
  }

  const [only] = chunks;

  if (kept > limit && only !== undefined) {
    const tail = only.slice(only.length - limit);
    const lineStart = tail.indexOf("\n");
    const trimmed = lineStart === -1 ? tail : tail.slice(lineStart + 1);

    chunks[0] = trimmed;
    kept = trimmed.length;
  }

  return kept;
};

const refusal = (
  threadId: ThreadId,
  terminalId: TerminalId,
  reason: typeof TerminalOpenRefusal.Type,
  message: string
) => new TerminalOpenError({ message, reason, threadId, terminalId });

const endingOf = (
  state: Option.Option<ThreadState>
): Option.Option<TerminalCloseReason> =>
  Option.flatMap(state, (thread) => {
    if (thread._tag !== "Thread") {
      return Option.none();
    }

    if (thread.deleted) {
      return Option.some<TerminalCloseReason>("deleted");
    }

    return thread.archived
      ? Option.some<TerminalCloseReason>("archived")
      : Option.none();
  });

const sameSize = (left: TerminalSize, right: TerminalSize): boolean =>
  left.cols === right.cols && left.rows === right.rows;

export class TerminalSessions extends Context.Service<
  TerminalSessions,
  {
    attach(
      threadId: ThreadId,
      terminalId: TerminalId,
      size: Option.Option<TerminalSize>
    ): Effect.Effect<TerminalAttachment, TerminalOpenError, Scope.Scope>;
  }
>()("cairn/server/terminal/TerminalSessions") {
  static readonly layerNoDeps = Layer.effect(
    TerminalSessions,
    Effect.gen(function* () {
      const host = yield* TerminalHost;
      const access = yield* DomainAccess;
      const folders = yield* ThreadFolders;
      const idleTimeout = yield* TerminalIdleTimeout;
      const backlogLimit = yield* TerminalBacklogLimit;
      const shell = yield* TerminalShell;
      const layerScope = yield* Effect.scope;
      const opening = yield* Semaphore.make(1);
      const sessions = new Map<ThreadId, Map<TerminalId, Session>>();

      const threadStateOf = (threadId: ThreadId) =>
        access
          .run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              return Option.some<ThreadState>(yield* threads.get(threadId));
            })
          )
          .pipe(Effect.orElseSucceed(() => Option.none<ThreadState>()));

      const live = (threadId: ThreadId, terminalId: TerminalId) =>
        Option.filter(
          Option.fromUndefinedOr(sessions.get(threadId)?.get(terminalId)),
          (session) => !Deferred.isDoneUnsafe(session.ended)
        );

      const sessionCount = (): number =>
        [...sessions.values()].reduce((total, held) => total + held.size, 0);

      const forget = (session: Session) => {
        const held = sessions.get(session.threadId);

        if (held?.get(session.terminalId) === session) {
          held.delete(session.terminalId);
        }

        if (held?.size === 0) {
          sessions.delete(session.threadId);
        }
      };

      const finish = Effect.fnUntraced(function* (
        session: Session,
        end: TerminalEnd
      ) {
        const first = yield* Deferred.succeed(session.ended, end);

        if (!first) {
          return;
        }

        yield* Effect.sync(() => {
          forget(session);

          for (const listener of session.listeners) {
            Queue.endUnsafe(listener.queue);
          }

          session.listeners.clear();
        });

        const ids = {
          threadId: session.threadId,
          terminalId: session.terminalId,
        };

        yield* end._tag === "Exited"
          ? Effect.logInfo("a terminal's shell exited").pipe(
              Effect.annotateLogs({
                event: "terminal_exited",
                ...ids,
                exitCode: end.exitCode,
                signal: Option.getOrNull(end.signal),
              })
            )
          : Effect.logInfo("closed a terminal").pipe(
              Effect.annotateLogs({
                event: "terminal_closed",
                ...ids,
                reason: end.reason,
              })
            );

        yield* Effect.forkIn(Scope.close(session.scope, Exit.void), layerScope);
      }, Effect.uninterruptible);

      const close = (session: Session, reason: TerminalCloseReason) =>
        finish(session, { _tag: "Closed", reason });

      const record = (session: Session, chunk: string) =>
        Effect.sync(() => {
          session.scrollback.push(chunk);
          session.scrollbackChars = trimScrollback(
            session.scrollback,
            session.scrollbackChars + chunk.length,
            SCROLLBACK_MAX_CHARS
          );

          for (const listener of session.listeners) {
            listener.unacknowledged += chunk.length;

            if (listener.unacknowledged > backlogLimit) {
              Queue.endUnsafe(listener.queue);
              session.listeners.delete(listener);
            } else {
              Queue.offerUnsafe(listener.queue, chunk);
            }
          }
        });

      const armIdle = Effect.fnUntraced(function* (session: Session) {
        if (
          session.listeners.size > 0 ||
          Option.isSome(session.idle) ||
          Deferred.isDoneUnsafe(session.ended)
        ) {
          return;
        }

        session.idle = Option.some(
          yield* Effect.sleep(idleTimeout).pipe(
            Effect.andThen(close(session, "idle")),
            Effect.forkIn(session.scope)
          )
        );
      });

      const disarmIdle = Effect.fnUntraced(function* (session: Session) {
        const timer = session.idle;

        session.idle = Option.none();

        if (Option.isSome(timer)) {
          yield* Fiber.interrupt(timer.value);
        }
      });

      const watchEnding = (session: Session) =>
        access
          .run(
            Effect.gen(function* () {
              const threads = yield* ThreadIndexView;

              return yield* threads
                .watch(Thread.ref(session.threadId))
                .pipe(
                  Stream.map(endingOf),
                  Stream.filter(Option.isSome),
                  Stream.runHead
                );
            })
          )
          .pipe(
            Effect.flatMap((ending) =>
              Option.match(Option.flatten(ending), {
                onSome: (reason) => close(session, reason),
                onNone: () =>
                  Effect.logWarning(
                    "a terminal's thread watch ended without the thread archived or deleted"
                  ).pipe(
                    Effect.annotateLogs({
                      threadId: session.threadId,
                      terminalId: session.terminalId,
                    })
                  ),
              })
            )
          );

      const open = Effect.fn("TerminalSessions.open")(function* (
        threadId: ThreadId,
        terminalId: TerminalId,
        requested: Option.Option<TerminalSize>
      ) {
        if (sessionCount() >= MAX_TERMINAL_SESSIONS) {
          return yield* refusal(
            threadId,
            terminalId,
            "TooManyTerminals",
            `Opening terminal ${String(terminalId)} refused: the brain already runs ${String(MAX_TERMINAL_SESSIONS)} terminals. Exit a shell in another terminal, then open this one again.`
          );
        }

        const folder = yield* folders.folderOf(threadId);

        if (Option.isNone(folder)) {
          return yield* refusal(
            threadId,
            terminalId,
            "NoFolder",
            `Opening terminal ${String(terminalId)} refused: thread ${threadId} has no folder on the brain's host to start a shell in.`
          );
        }

        const size = Option.getOrElse(requested, () => DEFAULT_TERMINAL_SIZE);
        const scope = yield* Scope.fork(layerScope);
        const pty = yield* host
          .spawn({
            file: shell.file,
            args: shell.args,
            cwd: folder.value,
            env: {
              ...sanitizedEnvironment(process.env),
              TERM: "xterm-256color",
              COLORTERM: "truecolor",
            },
            size,
          })
          .pipe(
            Scope.provide(scope),
            Effect.tapError((failure) =>
              Scope.close(scope, Exit.void).pipe(
                Effect.andThen(
                  Effect.logWarning(
                    "could not start a terminal's shell",
                    failure
                  )
                ),
                Effect.annotateLogs({
                  event: "terminal_refused",
                  threadId,
                  terminalId,
                  reason: "ShellFailed",
                })
              )
            ),
            Effect.mapError((failure) =>
              refusal(threadId, terminalId, "ShellFailed", failure.message)
            )
          );
        const session: Session = {
          threadId,
          terminalId,
          pty,
          scope,
          ended: yield* Deferred.make<TerminalEnd>(),
          listeners: new Set(),
          scrollback: [],
          scrollbackChars: 0,
          size,
          idle: Option.none(),
        };
        const held = sessions.get(threadId) ?? new Map<TerminalId, Session>();

        held.set(terminalId, session);
        sessions.set(threadId, held);

        yield* Effect.gen(function* () {
          yield* Stream.runForEach(pty.output, (chunk) =>
            record(session, chunk)
          );

          const exit = yield* pty.exit;

          yield* finish(session, {
            _tag: "Exited",
            exitCode: exit.exitCode,
            signal: exit.signal,
          });
        }).pipe(Effect.forkIn(scope));
        yield* watchEnding(session).pipe(Effect.forkIn(scope));

        yield* Effect.logInfo("opened a terminal").pipe(
          Effect.annotateLogs({
            event: "terminal_opened",
            threadId,
            terminalId,
            cols: size.cols,
            rows: size.rows,
            pid: pty.pid,
          })
        );

        return session;
      });

      const resize = Effect.fnUntraced(function* (
        session: Session,
        size: TerminalSize
      ) {
        if (
          sameSize(session.size, size) ||
          Deferred.isDoneUnsafe(session.ended)
        ) {
          return;
        }

        yield* Effect.gen(function* () {
          yield* session.pty.resize(size);

          session.size = size;

          yield* Effect.logInfo("resized a terminal").pipe(
            Effect.annotateLogs({
              event: "terminal_resized",
              threadId: session.threadId,
              terminalId: session.terminalId,
              cols: size.cols,
              rows: size.rows,
            })
          );
        }).pipe(
          Effect.catchTag("TerminalHostError", (failure) =>
            Effect.logWarning("could not resize a terminal").pipe(
              Effect.annotateLogs({
                threadId: session.threadId,
                terminalId: session.terminalId,
                operation: failure.operation,
              })
            )
          )
        );
      });

      const write = (session: Session, data: string) =>
        Deferred.isDoneUnsafe(session.ended)
          ? Effect.logDebug("dropped input for an ended terminal").pipe(
              Effect.annotateLogs({
                threadId: session.threadId,
                terminalId: session.terminalId,
              })
            )
          : session.pty.write(data).pipe(
              Effect.catchTag("TerminalHostError", (failure) =>
                Effect.logWarning("could not write to a terminal").pipe(
                  Effect.annotateLogs({
                    threadId: session.threadId,
                    terminalId: session.terminalId,
                    operation: failure.operation,
                  })
                )
              )
            );

      const join = Effect.fnUntraced(function* (session: Session) {
        const listener: Listener = {
          queue: yield* Queue.unbounded<string, Cause.Done>(),
          unacknowledged: 0,
        };
        const scrollback = yield* Effect.acquireRelease(
          Effect.gen(function* () {
            yield* disarmIdle(session);

            return yield* Effect.sync(() => {
              if (Deferred.isDoneUnsafe(session.ended)) {
                Queue.endUnsafe(listener.queue);
              } else {
                session.listeners.add(listener);
              }

              return session.scrollback.join("");
            });
          }),
          () =>
            Effect.sync(() => {
              session.listeners.delete(listener);
            }).pipe(Effect.andThen(armIdle(session)))
        );

        return {
          terminalId: session.terminalId,
          size: session.size,
          scrollback,
          output: Stream.fromQueue(listener.queue),
          end: Effect.gen(function* () {
            return (yield* Deferred.isDone(session.ended))
              ? Option.some(yield* Deferred.await(session.ended))
              : Option.none<TerminalEnd>();
          }),
          write: (data: string) => write(session, data),
          resize: (size: TerminalSize) => resize(session, size),
          acknowledge: (chars: number) =>
            Effect.sync(() => {
              listener.unacknowledged = Math.max(
                0,
                listener.unacknowledged - chars
              );
            }),
        } satisfies TerminalAttachment;
      });

      const attach = Effect.fn("TerminalSessions.attach")(
        function* (
          threadId: ThreadId,
          terminalId: TerminalId,
          size: Option.Option<TerminalSize>
        ) {
          const state = yield* threadStateOf(threadId);

          if (
            Option.isNone(state) ||
            state.value._tag !== "Thread" ||
            state.value.deleted
          ) {
            return yield* refusal(
              threadId,
              terminalId,
              "ThreadMissing",
              `Opening terminal ${String(terminalId)} refused: thread ${threadId} does not exist on this brain.`
            );
          }

          if (state.value.archived) {
            return yield* refusal(
              threadId,
              terminalId,
              "ThreadArchived",
              `Opening terminal ${String(terminalId)} refused: thread ${threadId} is archived. Unarchive it to open a terminal.`
            );
          }

          const session = yield* opening.withPermits(1)(
            Option.match(live(threadId, terminalId), {
              onNone: () => open(threadId, terminalId, size),
              onSome: (found) =>
                Option.match(size, {
                  onNone: () => Effect.succeed(found),
                  onSome: (wanted) => Effect.as(resize(found, wanted), found),
                }),
            })
          );

          return yield* join(session);
        },
        (effect, threadId, terminalId) =>
          effect.pipe(
            Effect.tapError((refused) =>
              refused.reason === "ShellFailed"
                ? Effect.void
                : Effect.logInfo("refused a terminal").pipe(
                    Effect.annotateLogs({
                      event: "terminal_refused",
                      threadId,
                      terminalId,
                      reason: refused.reason,
                    })
                  )
            )
          )
      );

      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          [...sessions.values()].flatMap((held) => [...held.values()]),
          (session) => close(session, "stopping"),
          { discard: true }
        )
      );

      return TerminalSessions.of({ attach });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(TerminalHost.layer)
  );
}
