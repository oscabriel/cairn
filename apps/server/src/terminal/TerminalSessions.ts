import { userInfo } from "node:os";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import type { DeviceId } from "@cairn/domain/Ids";
import { ThreadId } from "@cairn/domain/Ids";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  DEFAULT_TERMINAL_SIZE,
  TerminalId,
} from "@cairn/terminal/TerminalFrames";
import type {
  TerminalCloseReason,
  TerminalEnd,
  TerminalGrid,
  TerminalOutput,
  TerminalSize,
} from "@cairn/terminal/TerminalFrames";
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
  Random,
  Result,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type { Cause } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { TerminalHost } from "./TerminalHost.ts";
import type { PtyProcess } from "./TerminalHost.ts";
import { TerminalScreens } from "./TerminalScreens.ts";
import type { TerminalScreen, TerminalScreenError } from "./TerminalScreens.ts";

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
  "Occupied",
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

export type TerminalEvent =
  | typeof TerminalOutput.Type
  | typeof TerminalGrid.Type;

export interface TerminalDevice {
  readonly deviceId: DeviceId;
  readonly revoked: Effect.Effect<void>;
}

export interface TerminalViewer {
  readonly device: TerminalDevice;
  readonly size: Option.Option<TerminalSize>;
  readonly fresh: boolean;
  readonly acceptsSnapshot: boolean;
}

export interface TerminalAttachment {
  readonly sessionId: string;
  readonly terminalId: TerminalId;
  readonly size: TerminalSize;
  readonly snapshot: Option.Option<string>;
  readonly scrollback: string;
  readonly events: Stream.Stream<TerminalEvent>;
  readonly end: Effect.Effect<Option.Option<TerminalEnd>>;
  write(data: string): Effect.Effect<void>;
  reply(data: string): Effect.Effect<void>;
  run(data: string): Effect.Effect<void>;
  resize(size: Option.Option<TerminalSize>): Effect.Effect<void>;
  acknowledge(chars: number): Effect.Effect<void>;
}

interface Viewer {
  readonly queue: Queue.Queue<TerminalEvent, Cause.Done>;
  readonly deviceId: DeviceId;
  size: Option.Option<TerminalSize>;
  unacknowledged: number;
}

interface HeldScreen {
  readonly screen: TerminalScreen;
  readonly scope: Scope.Closeable;
}

interface Session {
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly terminalId: TerminalId;
  readonly pty: PtyProcess;
  readonly scope: Scope.Closeable;
  readonly ended: Deferred.Deferred<TerminalEnd>;
  readonly viewers: Set<Viewer>;
  readonly devices: Map<DeviceId, Fiber.Fiber<void>>;
  readonly scrollback: Array<string>;
  scrollbackChars: number;
  screen: Option.Option<HeldScreen>;
  size: TerminalSize;
  replier: Option.Option<Viewer>;
  runner: Option.Option<Viewer>;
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

export const sharedGridOf = (
  sizes: ReadonlyArray<Option.Option<TerminalSize>>
): Option.Option<TerminalSize> => {
  const wanted = sizes.filter(Option.isSome).map((size) => size.value);
  const [first] = wanted;

  if (first === undefined) {
    return Option.none();
  }

  let { cols, rows } = first;

  for (const size of wanted) {
    cols = Math.min(cols, size.cols);
    rows = Math.min(rows, size.rows);
  }

  return Option.some({ cols, rows });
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

const isHeldBy = (role: Option.Option<Viewer>, viewer: Viewer): boolean =>
  Option.exists(role, (holder) => holder === viewer);

export class TerminalSessions extends Context.Service<
  TerminalSessions,
  {
    attach(
      threadId: ThreadId,
      terminalId: TerminalId,
      viewer: TerminalViewer
    ): Effect.Effect<TerminalAttachment, TerminalOpenError, Scope.Scope>;
    close(
      threadId: ThreadId,
      terminalId: TerminalId,
      deviceId: DeviceId,
      sessionId: string
    ): Effect.Effect<boolean>;
  }
>()("cairn/server/terminal/TerminalSessions") {
  static readonly layerNoDeps = Layer.effect(
    TerminalSessions,
    Effect.gen(function* () {
      const host = yield* TerminalHost;
      const screens = yield* TerminalScreens;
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

      const idsOf = (session: Session) => ({
        threadId: session.threadId,
        terminalId: session.terminalId,
      });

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
        end: TerminalEnd,
        by: Option.Option<DeviceId>
      ) {
        const first = yield* Deferred.succeed(session.ended, end);

        if (!first) {
          return;
        }

        yield* Effect.sync(() => {
          forget(session);

          for (const viewer of session.viewers) {
            Queue.endUnsafe(viewer.queue);
          }

          session.viewers.clear();
          session.replier = Option.none();
          session.runner = Option.none();
        });

        yield* end._tag === "Exited"
          ? Effect.logInfo("a terminal's shell exited").pipe(
              Effect.annotateLogs({
                event: "terminal_exited",
                ...idsOf(session),
                exitCode: end.exitCode,
                signal: Option.getOrNull(end.signal),
              })
            )
          : Effect.logInfo("closed a terminal").pipe(
              Effect.annotateLogs({
                event: "terminal_closed",
                ...idsOf(session),
                reason: end.reason,
                ...Option.match(by, {
                  onNone: () => ({}),
                  onSome: (deviceId) => ({ deviceId }),
                }),
              })
            );

        yield* Effect.forkIn(Scope.close(session.scope, Exit.void), layerScope);
      }, Effect.uninterruptible);

      const close = (
        session: Session,
        reason: TerminalCloseReason,
        by: Option.Option<DeviceId> = Option.none()
      ) => finish(session, { _tag: "Closed", reason }, by);

      const dropScreen = Effect.fnUntraced(function* (
        session: Session,
        failure: TerminalScreenError
      ) {
        const held = session.screen;

        if (Option.isNone(held)) {
          return;
        }

        session.screen = Option.none();

        yield* Scope.close(held.value.scope, Exit.void);
        yield* Effect.logWarning(
          "a terminal's screen failed, so it reattaches with raw scrollback"
        ).pipe(
          Effect.annotateLogs({
            event: "terminal_degraded",
            ...idsOf(session),
            operation: failure.operation,
            fault: failure.fault,
          })
        );
      });

      const record = Effect.fnUntraced(function* (
        session: Session,
        data: string
      ) {
        const written = yield* Effect.sync(() => {
          session.scrollback.push(data);
          session.scrollbackChars = trimScrollback(
            session.scrollback,
            session.scrollbackChars + data.length,
            SCROLLBACK_MAX_CHARS
          );

          const screenWrite = Option.match(session.screen, {
            onNone: () => Result.void,
            onSome: (held) => held.screen.write(data),
          });

          for (const viewer of session.viewers) {
            viewer.unacknowledged += data.length;

            if (viewer.unacknowledged > backlogLimit) {
              Queue.endUnsafe(viewer.queue);
              session.viewers.delete(viewer);
            } else {
              Queue.offerUnsafe(viewer.queue, { _tag: "Output", data });
            }
          }

          return screenWrite;
        });

        if (Result.isFailure(written)) {
          yield* dropScreen(session, written.failure);
        }
      });

      const regrid = Effect.fnUntraced(function* (
        session: Session,
        joining: Option.Option<TerminalSize>
      ) {
        const wanted = sharedGridOf([
          ...[...session.viewers].map((viewer) => viewer.size),
          joining,
        ]);

        if (
          Option.isNone(wanted) ||
          sameSize(session.size, wanted.value) ||
          Deferred.isDoneUnsafe(session.ended)
        ) {
          return;
        }

        const size = wanted.value;
        const screenResize = Option.match(session.screen, {
          onNone: () => Result.void,
          onSome: (held) => held.screen.resize(size),
        });

        if (Result.isFailure(screenResize)) {
          yield* dropScreen(session, screenResize.failure);
        }

        yield* session.pty.resize(size).pipe(
          Effect.catchTag("TerminalHostError", (failure) =>
            Effect.logWarning("could not resize a terminal").pipe(
              Effect.annotateLogs({
                ...idsOf(session),
                operation: failure.operation,
              })
            )
          )
        );

        yield* Effect.sync(() => {
          session.size = size;

          for (const viewer of session.viewers) {
            Queue.offerUnsafe(viewer.queue, {
              _tag: "Grid",
              cols: size.cols,
              rows: size.rows,
            });
          }
        });

        yield* Effect.logInfo("resized a terminal").pipe(
          Effect.annotateLogs({
            event: "terminal_resized",
            ...idsOf(session),
            cols: size.cols,
            rows: size.rows,
          })
        );
      });

      const armIdle = Effect.fnUntraced(function* (session: Session) {
        if (
          session.viewers.size > 0 ||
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

      const revoke = Effect.fnUntraced(function* (
        session: Session,
        deviceId: DeviceId
      ) {
        session.devices.delete(deviceId);

        if (session.devices.size === 0) {
          yield* close(session, "revoked", Option.some(deviceId));

          return;
        }

        yield* Effect.logInfo(
          "kept a terminal another device shares after a revocation"
        ).pipe(
          Effect.annotateLogs({
            event: "terminal_kept",
            ...idsOf(session),
            deviceId,
            devices: session.devices.size,
          })
        );
      });

      const associate = Effect.fnUntraced(function* (
        session: Session,
        device: TerminalDevice
      ) {
        if (
          session.devices.has(device.deviceId) ||
          Deferred.isDoneUnsafe(session.ended)
        ) {
          return;
        }

        const watcher = yield* device.revoked.pipe(
          Effect.andThen(revoke(session, device.deviceId)),
          Effect.forkIn(session.scope, { startImmediately: false })
        );

        session.devices.set(device.deviceId, watcher);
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
                  ).pipe(Effect.annotateLogs(idsOf(session))),
              })
            )
          );

      const openScreen = Effect.fnUntraced(function* (
        parent: Scope.Closeable,
        size: TerminalSize,
        ids: { readonly threadId: ThreadId; readonly terminalId: TerminalId }
      ) {
        const scope = yield* Scope.fork(parent);

        return yield* screens.open(size).pipe(
          Scope.provide(scope),
          Effect.map((screen) => Option.some<HeldScreen>({ screen, scope })),
          Effect.catchTag("TerminalScreenError", (failure) =>
            Scope.close(scope, Exit.void).pipe(
              Effect.andThen(
                Effect.logWarning(
                  "could not open a terminal's screen, so it keeps raw scrollback only"
                )
              ),
              Effect.annotateLogs({
                event: "terminal_degraded",
                ...ids,
                operation: failure.operation,
                fault: failure.fault,
              }),
              Effect.as(Option.none<HeldScreen>())
            )
          )
        );
      });

      const open = Effect.fn("TerminalSessions.open")(function* (
        threadId: ThreadId,
        terminalId: TerminalId,
        viewer: TerminalViewer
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

        const size = Option.getOrElse(viewer.size, () => DEFAULT_TERMINAL_SIZE);
        const scope = yield* Scope.fork(layerScope);
        const pty = yield* host
          .spawn({
            file: shell.file,
            args: shell.args,
            cwd: folder.value,
            env: {
              ...sanitizedEnvironment(process.env),
              TERM: "xterm-256color",
              TERM_PROGRAM: "Cairn",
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
                  deviceId: viewer.device.deviceId,
                  reason: "ShellFailed",
                })
              )
            ),
            Effect.mapError((failure) =>
              refusal(threadId, terminalId, "ShellFailed", failure.message)
            )
          );
        const screen = yield* openScreen(scope, size, { threadId, terminalId });
        const session: Session = {
          sessionId: String(yield* Random.nextInt),
          threadId,
          terminalId,
          pty,
          scope,
          ended: yield* Deferred.make<TerminalEnd>(),
          viewers: new Set(),
          devices: new Map(),
          scrollback: [],
          scrollbackChars: 0,
          screen,
          size,
          replier: Option.none(),
          runner: Option.none(),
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

          yield* finish(
            session,
            {
              _tag: "Exited",
              exitCode: exit.exitCode,
              signal: exit.signal,
            },
            Option.none()
          );
        }).pipe(Effect.forkIn(scope));
        yield* watchEnding(session).pipe(Effect.forkIn(scope));

        yield* Effect.logInfo("opened a terminal").pipe(
          Effect.annotateLogs({
            event: "terminal_opened",
            threadId,
            terminalId,
            deviceId: viewer.device.deviceId,
            cols: size.cols,
            rows: size.rows,
            pid: pty.pid,
            fresh: viewer.fresh,
            screen: Option.isSome(screen),
          })
        );

        return session;
      });

      const writeTo = (session: Session, data: string) =>
        session.pty.write(data).pipe(
          Effect.catchTag("TerminalHostError", (failure) =>
            Effect.logWarning("could not write to a terminal").pipe(
              Effect.annotateLogs({
                ...idsOf(session),
                operation: failure.operation,
              })
            )
          )
        );

      const dropped = (session: Session, viewer: Viewer, what: string) =>
        Effect.logDebug(`dropped a terminal ${what}`).pipe(
          Effect.annotateLogs({
            event: "terminal_dropped",
            ...idsOf(session),
            deviceId: viewer.deviceId,
            what,
          })
        );

      const write = (session: Session, viewer: Viewer, data: string) => {
        if (
          Deferred.isDoneUnsafe(session.ended) ||
          !session.viewers.has(viewer)
        ) {
          return dropped(session, viewer, "input");
        }

        session.runner = Option.none();

        return writeTo(session, data);
      };

      const reply = (session: Session, viewer: Viewer, data: string) => {
        const answers =
          !Deferred.isDoneUnsafe(session.ended) &&
          session.viewers.has(viewer) &&
          Option.match(session.replier, {
            onNone: () => true,
            onSome: (holder) =>
              holder === viewer || !session.viewers.has(holder),
          });

        if (!answers) {
          return dropped(session, viewer, "reply");
        }

        session.replier = Option.some(viewer);

        return writeTo(session, data);
      };

      const run = (session: Session, viewer: Viewer, data: string) => {
        const permitted =
          !Deferred.isDoneUnsafe(session.ended) &&
          session.viewers.has(viewer) &&
          isHeldBy(session.runner, viewer);

        session.runner = Option.none();

        return permitted
          ? writeTo(session, data).pipe(
              Effect.andThen(
                Effect.logInfo("ran a command in a fresh terminal").pipe(
                  Effect.annotateLogs({
                    event: "terminal_ran",
                    ...idsOf(session),
                    deviceId: viewer.deviceId,
                  })
                )
              )
            )
          : Effect.logInfo("refused a run outside a fresh terminal").pipe(
              Effect.annotateLogs({
                event: "terminal_unran",
                ...idsOf(session),
                deviceId: viewer.deviceId,
              })
            );
      };

      const prefer = (
        session: Session,
        viewer: Viewer,
        size: Option.Option<TerminalSize>
      ) =>
        Effect.suspend(() => {
          viewer.size = size;

          return regrid(session, Option.none());
        });

      const leave = Effect.fnUntraced(function* (
        session: Session,
        viewer: Viewer
      ) {
        yield* Effect.sync(() => {
          session.viewers.delete(viewer);

          if (isHeldBy(session.replier, viewer)) {
            session.replier = Option.none();
          }

          if (isHeldBy(session.runner, viewer)) {
            session.runner = Option.none();
          }
        });

        if (Deferred.isDoneUnsafe(session.ended)) {
          return;
        }

        yield* Effect.logInfo("detached a terminal").pipe(
          Effect.annotateLogs({
            event: "terminal_detached",
            ...idsOf(session),
            deviceId: viewer.deviceId,
            viewers: session.viewers.size,
          })
        );
        yield* regrid(session, Option.none());
        yield* armIdle(session);
      });

      const snapshotOf = (
        session: Session
      ): Result.Result<Option.Option<string>, TerminalScreenError> =>
        Option.match(session.screen, {
          onNone: () => Result.succeedNone,
          onSome: (held) => Result.map(held.screen.snapshot(), Option.some),
        });

      const join = Effect.fnUntraced(function* (
        session: Session,
        wanted: TerminalViewer,
        created: boolean
      ) {
        const viewer: Viewer = {
          queue: yield* Queue.unbounded<TerminalEvent, Cause.Done>(),
          deviceId: wanted.device.deviceId,
          size: wanted.size,
          unacknowledged: 0,
        };
        const view = yield* Effect.acquireRelease(
          Effect.gen(function* () {
            yield* disarmIdle(session);
            yield* regrid(session, wanted.size);

            const taken = yield* Effect.sync(() => {
              if (Deferred.isDoneUnsafe(session.ended)) {
                Queue.endUnsafe(viewer.queue);

                return {
                  size: session.size,
                  snapshot: Result.succeedNone,
                  scrollback: session.scrollback.join(""),
                };
              }

              const snapshot = wanted.acceptsSnapshot
                ? snapshotOf(session)
                : Result.succeedNone;

              session.viewers.add(viewer);

              if (created && wanted.fresh) {
                session.runner = Option.some(viewer);
              }

              return {
                size: session.size,
                snapshot,
                scrollback: Result.isSuccess(snapshot)
                  ? Option.match(snapshot.success, {
                      onNone: () => session.scrollback.join(""),
                      onSome: () => "",
                    })
                  : session.scrollback.join(""),
              };
            });

            if (Result.isFailure(taken.snapshot)) {
              yield* taken.snapshot.failure.fault === "Refused"
                ? Effect.logInfo(
                    "a terminal's screen could not snapshot, so this socket gets raw scrollback"
                  ).pipe(
                    Effect.annotateLogs({
                      event: "terminal_unsnapped",
                      ...idsOf(session),
                    })
                  )
                : dropScreen(session, taken.snapshot.failure);
            }

            yield* associate(session, wanted.device);
            yield* regrid(session, Option.none());
            yield* Effect.logInfo("attached a terminal").pipe(
              Effect.annotateLogs({
                event: "terminal_attached",
                ...idsOf(session),
                deviceId: viewer.deviceId,
                viewers: session.viewers.size,
                snapshot: Result.isSuccess(taken.snapshot)
                  ? Option.isSome(taken.snapshot.success)
                  : false,
              })
            );

            return {
              size: taken.size,
              snapshot: Result.getOrElse(taken.snapshot, () =>
                Option.none<string>()
              ),
              scrollback: taken.scrollback,
            };
          }),
          () => leave(session, viewer)
        );

        return {
          sessionId: session.sessionId,
          terminalId: session.terminalId,
          size: view.size,
          snapshot: view.snapshot,
          scrollback: view.scrollback,
          events: Stream.fromQueue(viewer.queue),
          end: Effect.gen(function* () {
            return (yield* Deferred.isDone(session.ended))
              ? Option.some(yield* Deferred.await(session.ended))
              : Option.none<TerminalEnd>();
          }),
          write: (data: string) =>
            Effect.suspend(() => write(session, viewer, data)),
          reply: (data: string) =>
            Effect.suspend(() => reply(session, viewer, data)),
          run: (data: string) =>
            Effect.suspend(() => run(session, viewer, data)),
          resize: (size: Option.Option<TerminalSize>) =>
            prefer(session, viewer, size),
          acknowledge: (chars: number) =>
            Effect.sync(() => {
              viewer.unacknowledged = Math.max(
                0,
                viewer.unacknowledged - chars
              );
            }),
        } satisfies TerminalAttachment;
      });

      const attach = Effect.fn("TerminalSessions.attach")(
        function* (
          threadId: ThreadId,
          terminalId: TerminalId,
          viewer: TerminalViewer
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

          return yield* opening.withPermit(
            Effect.gen(function* () {
              const existing = live(threadId, terminalId);

              if (Option.isSome(existing)) {
                if (viewer.fresh) {
                  return yield* refusal(
                    threadId,
                    terminalId,
                    "Occupied",
                    `Terminal ${String(terminalId)} already has a shell. Choose a free terminal to run the command.`
                  );
                }

                return yield* join(existing.value, viewer, false);
              }

              const session = yield* open(threadId, terminalId, viewer);

              return yield* join(session, viewer, true);
            }).pipe(Effect.uninterruptible)
          );
        },
        (effect, threadId, terminalId, viewer) =>
          effect.pipe(
            Effect.tapError((refused) =>
              refused.reason === "ShellFailed"
                ? Effect.void
                : Effect.logInfo("refused a terminal").pipe(
                    Effect.annotateLogs({
                      event: "terminal_refused",
                      threadId,
                      terminalId,
                      deviceId: viewer.device.deviceId,
                      reason: refused.reason,
                    })
                  )
            )
          )
      );

      const closeTerminal = Effect.fn("TerminalSessions.close")(
        function* (
          threadId: ThreadId,
          terminalId: TerminalId,
          deviceId: DeviceId,
          sessionId: string
        ) {
          const found = live(threadId, terminalId);

          if (Option.isNone(found) || found.value.sessionId !== sessionId) {
            return false;
          }

          yield* close(found.value, "closed", Option.some(deviceId));

          return true;
        },
        (effect) => opening.withPermit(effect)
      );

      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          [...sessions.values()].flatMap((held) => [...held.values()]),
          (session) => close(session, "stopping"),
          { discard: true }
        )
      );

      return TerminalSessions.of({ attach, close: closeTerminal });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Layer.mergeAll(TerminalHost.layer, TerminalScreens.layer))
  );
}
