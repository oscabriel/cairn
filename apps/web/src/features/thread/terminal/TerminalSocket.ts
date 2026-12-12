import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import { TERMINAL_SNAPSHOT_FORMAT } from "@cairn/terminal/TerminalFrames";
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import { Socket } from "effect/socket";
import { UiSchema } from "effect/ui";

import { BrainAccess } from "../../../queries/BrainAccess.ts";
import type { BrainHttp, BrainTarget } from "../../../queries/BrainHttp.ts";
import { ConnectionWake } from "../../../queries/ConnectionSupervisor.ts";
import {
  TicketWebSocket,
  UNAUTHORIZED_CLOSE,
  socketUrlOf,
} from "../../../queries/TicketWebSocket.ts";
import { PROBE_WINDOW, redialDelay } from "../../../queries/TranscriptQuery.ts";
import {
  decodeServerFrame,
  encodeClientFrame,
  endText,
  inputFrames,
  replyFrames,
  runFrame,
  snapshotBytes,
  TERMINAL_SOCKET_CLOSE,
} from "./TerminalWire.ts";
import type { TerminalEnd, TerminalSize } from "./TerminalWire.ts";

export const ACK_EVERY = Duration.millis(100);

export const TERMINAL_SILENCE_LIMIT = Duration.seconds(35);

export const OPEN_ATTEMPTS = 3;

export const TerminalReport = UiSchema.TaggedEnum({
  Attached: { sessionId: Schema.Option(Schema.String) },
  Ran: {},
  Ended: { text: Schema.String },
  Failed: { text: Schema.String },
  Selected: { text: Schema.String },
});

export type TerminalReport = typeof TerminalReport.Type;

export interface TerminalAttach {
  readonly snapshot: Option.Option<Uint8Array>;
  readonly scrollback: string;
  readonly grid: TerminalSize;
}

export interface TerminalScreen {
  readonly size: Effect.Effect<Option.Option<TerminalSize>>;
  readonly reset: (attach: TerminalAttach) => Effect.Effect<boolean>;
  readonly write: (data: string) => Effect.Effect<void>;
  readonly grid: (size: TerminalSize) => Effect.Effect<void>;
  readonly notice: (text: string) => Effect.Effect<void>;
  readonly input: Stream.Stream<string>;
  readonly replies: Stream.Stream<string>;
  readonly resized: Stream.Stream<Option.Option<TerminalSize>>;
  readonly focused: Stream.Stream<unknown>;
}

export interface TerminalKey {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly terminalId: number;
}

export const terminalPathOf = (target: BrainTarget, key: TerminalKey): string =>
  `${target.baseUrl}/api/threads/${encodeURIComponent(key.threadId)}/terminals/${String(key.terminalId)}`;

export const terminalUrlOf = (
  target: BrainTarget,
  key: TerminalKey,
  size: Option.Option<TerminalSize>,
  fresh: boolean,
  snapshots: boolean
): string => {
  const url = new URL(socketUrlOf(terminalPathOf(target, key)));

  if (Option.isSome(size)) {
    url.searchParams.set("cols", String(size.value.cols));
    url.searchParams.set("rows", String(size.value.rows));
  }

  if (snapshots && !fresh) {
    url.searchParams.set("snapshot", TERMINAL_SNAPSHOT_FORMAT);
  }

  if (fresh) {
    url.searchParams.set("fresh", "1");
  }

  return url.toString();
};

class TerminalSocketSilent extends Schema.TaggedError<TerminalSocketSilent>()(
  "TerminalSocketSilent",
  {}
) {}

class SnapshotRefused extends Schema.TaggedError<SnapshotRefused>()(
  "SnapshotRefused",
  {}
) {}

type Outcome =
  | { readonly _tag: "Ended"; readonly end: TerminalEnd }
  | { readonly _tag: "Revoked" }
  | { readonly _tag: "Redial"; readonly at: "once" | "backoff" };

const closeCodeOf = (cause: Cause.Cause<unknown>): Option.Option<number> =>
  Option.flatMap(Cause.findErrorOption(cause), (found) =>
    Socket.isSocketError(found) && found.reason._tag === "SocketCloseError"
      ? Option.some(found.reason.code)
      : Option.none()
  );

const outcomeOfFailure = (cause: Cause.Cause<unknown>): Outcome => {
  const code = closeCodeOf(cause);

  if (
    Option.contains(code, TERMINAL_SOCKET_CLOSE.revoked) ||
    Option.contains(code, UNAUTHORIZED_CLOSE)
  ) {
    return { _tag: "Revoked" };
  }

  return Option.contains(code, TERMINAL_SOCKET_CLOSE.lagging) ||
    Option.exists(
      Cause.findErrorOption(cause),
      (failure) =>
        Predicate.isTagged(failure, "TerminalSocketSilent") ||
        Predicate.isTagged(failure, "SnapshotRefused")
    )
    ? { _tag: "Redial", at: "once" }
    : { _tag: "Redial", at: "backoff" };
};

const textOf = (data: string | Uint8Array): string =>
  Predicate.isString(data) ? data : new TextDecoder().decode(data);

interface Connection {
  readonly socket: Socket.Socket;
  readonly screen: TerminalScreen;
  readonly outbox: Queue.Queue<string>;
  readonly probes: Queue.Dequeue<true>;
  readonly attaches: Ref.Ref<number>;
  readonly fresh: Ref.Ref<boolean>;
  readonly snapshots: Ref.Ref<boolean>;
  readonly run: Ref.Ref<Option.Option<string>>;
  readonly reports: Queue.Queue<TerminalReport, Cause.Done>;
}

const connectOnce = Effect.fnUntraced(function* (connection: Connection) {
  const { attaches, fresh, outbox, probes, reports, run, screen, socket } =
    connection;
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const heard = yield* Ref.make({
    frames: 0,
    at: yield* Clock.currentTimeMillis,
  });
  const drawn = yield* Ref.make(0);

  const answer = (data: string) =>
    Option.match(decodeServerFrame(data), {
      onNone: () => Effect.succeedNone,
      onSome: (frame) =>
        Match.valueTags(frame, {
          Attached: (attach) =>
            Effect.gen(function* () {
              const restored = yield* screen.reset({
                snapshot: snapshotBytes(attach.snapshot),
                scrollback: attach.scrollback,
                grid: { cols: attach.cols, rows: attach.rows },
              });
              if (
                !restored &&
                attach.snapshot !== undefined &&
                attach.scrollback === "" &&
                (yield* Ref.getAndSet(connection.snapshots, false))
              ) {
                return yield* new SnapshotRefused();
              }

              yield* Ref.update(attaches, (count) => count + 1);
              yield* Ref.set(fresh, false);
              yield* Queue.offer(
                reports,
                TerminalReport.Attached({
                  sessionId: Option.fromUndefinedOr(attach.sessionId),
                })
              );

              const pending = yield* Ref.getAndSet(run, Option.none());

              if (Option.isSome(pending)) {
                yield* writer.write(pending.value);
                yield* Queue.offer(reports, TerminalReport.Ran());
              }

              return Option.none<TerminalEnd>();
            }),
          Output: (output) =>
            Effect.gen(function* () {
              yield* screen.write(output.data);
              yield* Ref.update(drawn, (chars) => chars + output.data.length);

              return Option.none<TerminalEnd>();
            }),
          Grid: (grid) =>
            Effect.as(
              screen.grid({ cols: grid.cols, rows: grid.rows }),
              Option.none<TerminalEnd>()
            ),
          Heartbeat: () => Effect.succeedNone,
          Exited: (end) => Effect.succeedSome<TerminalEnd>(end),
          Closed: (end) => Effect.succeedSome<TerminalEnd>(end),
        }),
    });

  const read = Effect.gen(function* () {
    while (true) {
      const frames = yield* reader.pull;
      const at = yield* Clock.currentTimeMillis;

      yield* Ref.update(heard, (last) => ({
        frames: last.frames + frames.length,
        at,
      }));

      for (const data of frames) {
        const end = yield* answer(textOf(data));

        if (Option.isSome(end)) {
          return end.value;
        }
      }
    }
  });

  const send = Effect.forever(
    Effect.flatMap(Queue.take(outbox), (frame) => writer.write(frame))
  );

  const acknowledge = Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep(ACK_EVERY);

      const chars = yield* Ref.getAndSet(drawn, 0);

      if (chars > 0) {
        yield* writer.write(encodeClientFrame({ _tag: "Ack", chars }));
      }
    })
  );

  const watch = Effect.gen(function* () {
    while (true) {
      const { at } = yield* Ref.get(heard);
      const now = yield* Clock.currentTimeMillis;
      const left = at + Duration.toMillis(TERMINAL_SILENCE_LIMIT) - now;

      if (left <= 0) {
        return yield* new TerminalSocketSilent();
      }

      yield* Effect.sleep(Duration.millis(left));
    }
  });

  const probe = Effect.gen(function* () {
    while (true) {
      yield* Queue.take(probes);

      const before = yield* Ref.get(heard);

      yield* writer.write(encodeClientFrame({ _tag: "Ping" }));
      yield* Effect.sleep(PROBE_WINDOW);

      const after = yield* Ref.get(heard);

      if (after.frames === before.frames) {
        return yield* new TerminalSocketSilent();
      }
    }
  });

  return yield* Effect.raceAllFirst([read, send, acknowledge, watch, probe]);
}, Effect.scoped);

const resizeFrame = (size: Option.Option<TerminalSize>): string =>
  encodeClientFrame(
    Option.isSome(size)
      ? { _tag: "Resize", cols: size.value.cols, rows: size.value.rows }
      : { _tag: "Hidden" }
  );

const UNAVAILABLE_TEXT =
  "The brain is not reachable, so the terminal could not be opened.";

const REFUSED_TEXT =
  "The terminal could not be opened. The thread may have no folder, be archived, or already hold eight terminals.";

const REVOKED_TEXT = "The brain no longer admits this device to the terminal.";

const RUN_REFUSED_TEXT =
  "The command was not run. The connection may have dropped or the terminal may already be open. Choose Start again to check the shell, then run the command in a new tab.";

const RUN_TOO_LONG_TEXT =
  "The command was not run, because it is too long to send to a terminal.";

export const terminalSession = (
  key: TerminalKey,
  screen: TerminalScreen,
  command: Option.Option<string>
): Stream.Stream<TerminalReport, never, BrainAccess | BrainHttp> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const wake = yield* ConnectionWake;
      const outer = yield* Effect.context<BrainHttp>();
      const reports = yield* Queue.unbounded<TerminalReport, Cause.Done>();
      const finish = (report: TerminalReport) =>
        Effect.andThen(Queue.offer(reports, report), Queue.end(reports));
      const reached = yield* Effect.exit(access.targetOf(key.brainId));

      if (Exit.isFailure(reached)) {
        yield* finish(TerminalReport.Failed({ text: UNAVAILABLE_TEXT }));

        return Stream.fromQueue(reports);
      }

      const pending = Option.map(command, runFrame);

      if (Option.exists(pending, Option.isNone)) {
        yield* finish(TerminalReport.Failed({ text: RUN_TOO_LONG_TEXT }));

        return Stream.fromQueue(reports);
      }

      const target = reached.value;
      const run = yield* Ref.make(Option.flatten(pending));
      const fresh = yield* Ref.make(Option.isSome(command));
      const snapshots = yield* Ref.make(true);
      const outbox = yield* Queue.unbounded<string>();
      const probes = yield* Queue.sliding<true>(1);
      const attaches = yield* Ref.make(0);
      const sockets = yield* Layer.build(
        TicketWebSocket(target, (failed) => access.report(key.brainId, failed))
      ).pipe(Effect.provideContext(outer));
      const socket = yield* Socket.makeWebSocket(
        Effect.gen(function* () {
          return terminalUrlOf(
            target,
            key,
            yield* screen.size,
            yield* Ref.get(fresh),
            yield* Ref.get(snapshots)
          );
        })
      ).pipe(Effect.provideContext(sockets));

      yield* Effect.forkScoped(
        Stream.runForEach(screen.input, (data) =>
          Queue.offerAll(outbox, inputFrames(data))
        )
      );
      yield* Effect.forkScoped(
        Stream.runForEach(screen.replies, (data) =>
          Queue.offerAll(outbox, replyFrames(data))
        )
      );
      yield* Effect.forkScoped(
        Stream.runForEach(screen.resized, (size) =>
          Queue.offer(outbox, resizeFrame(size))
        )
      );
      yield* Effect.forkScoped(
        Stream.runForEach(screen.focused, () =>
          Effect.flatMap(screen.size, (size) =>
            Queue.offer(outbox, resizeFrame(size))
          )
        )
      );
      yield* Effect.forkScoped(
        Stream.runForEach(wake, () => Queue.offer(probes, true))
      );

      const dial = Effect.gen(function* () {
        let failures = 0;

        while (true) {
          const attachesBefore = yield* Ref.get(attaches);
          const exit = yield* Effect.exit(
            connectOnce({
              socket,
              screen,
              outbox,
              probes,
              attaches,
              fresh,
              snapshots,
              run,
              reports,
            })
          );
          const attachesAfter = yield* Ref.get(attaches);
          const outcome: Outcome = Exit.isSuccess(exit)
            ? { _tag: "Ended", end: exit.value }
            : outcomeOfFailure(exit.cause);

          if (outcome._tag === "Ended") {
            const text = endText(outcome.end);

            yield* screen.notice(text);

            return yield* finish(TerminalReport.Ended({ text }));
          }

          if (outcome._tag === "Revoked") {
            return yield* finish(TerminalReport.Failed({ text: REVOKED_TEXT }));
          }

          failures = attachesAfter > attachesBefore ? 1 : failures + 1;

          if (attachesAfter === 0 && failures >= OPEN_ATTEMPTS) {
            return yield* finish(
              TerminalReport.Failed({
                text: Option.isSome(command) ? RUN_REFUSED_TEXT : REFUSED_TEXT,
              })
            );
          }

          if (outcome.at === "backoff") {
            yield* Effect.sleep(redialDelay(failures - 1));
          }
        }
      });

      yield* Effect.forkScoped(dial);

      return Stream.fromQueue(reports);
    })
  );
