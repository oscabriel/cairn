import type { BrainId, ThreadId } from "@cairn/domain/Ids";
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
import { TerminalRequests } from "./TerminalRequests.ts";
import {
  decodeServerFrame,
  encodeClientFrame,
  endText,
  inputFrames,
  TERMINAL_SOCKET_CLOSE,
} from "./TerminalWire.ts";
import type { TerminalEnd, TerminalSize } from "./TerminalWire.ts";

export const ACK_EVERY = Duration.millis(100);

export const TERMINAL_SILENCE_LIMIT = Duration.seconds(35);

export const OPEN_ATTEMPTS = 3;

export const TerminalReport = UiSchema.TaggedEnum({
  Attached: {},
  Ended: { text: Schema.String },
  Failed: { text: Schema.String },
  Selected: { text: Schema.String },
});

export type TerminalReport = typeof TerminalReport.Type;

export interface TerminalScreen {
  readonly size: Effect.Effect<TerminalSize>;
  readonly reset: (scrollback: string) => Effect.Effect<void>;
  readonly write: (data: string) => Effect.Effect<void>;
  readonly notice: (text: string) => Effect.Effect<void>;
  readonly input: Stream.Stream<string>;
  readonly resized: Stream.Stream<TerminalSize>;
  readonly focused: Stream.Stream<unknown>;
}

export interface TerminalKey {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly terminalId: number;
}

export const terminalUrlOf = (
  target: BrainTarget,
  key: TerminalKey,
  size: TerminalSize
): string => {
  const url = new URL(
    socketUrlOf(
      `${target.baseUrl}/api/threads/${encodeURIComponent(key.threadId)}/terminals/${String(key.terminalId)}`
    )
  );

  url.searchParams.set("cols", String(size.cols));
  url.searchParams.set("rows", String(size.rows));

  return url.toString();
};

class TerminalSocketSilent extends Schema.TaggedError<TerminalSocketSilent>()(
  "TerminalSocketSilent",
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
      Predicate.isTagged("TerminalSocketSilent")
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
  readonly reports: Queue.Queue<TerminalReport, Cause.Done>;
}

const connectOnce = Effect.fnUntraced(function* (connection: Connection) {
  const { attaches, outbox, probes, reports, screen, socket } = connection;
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
              yield* screen.reset(attach.scrollback);
              yield* Ref.update(attaches, (count) => count + 1);
              yield* Queue.offer(reports, TerminalReport.Attached());

              return Option.none<TerminalEnd>();
            }),
          Output: (output) =>
            Effect.gen(function* () {
              yield* screen.write(output.data);
              yield* Ref.update(drawn, (chars) => chars + output.data.length);

              return Option.none<TerminalEnd>();
            }),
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

const resizeFrame = (size: TerminalSize): string =>
  encodeClientFrame({ _tag: "Resize", cols: size.cols, rows: size.rows });

const UNAVAILABLE_TEXT =
  "The brain is not reachable, so the terminal could not be opened.";

const REFUSED_TEXT =
  "The terminal could not be opened. The thread may have no folder, be archived, or already hold eight terminals.";

const REVOKED_TEXT = "The brain no longer admits this device to the terminal.";

export const terminalSession = (
  key: TerminalKey,
  screen: TerminalScreen
): Stream.Stream<
  TerminalReport,
  never,
  BrainAccess | BrainHttp | TerminalRequests
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const requests = yield* TerminalRequests;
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

      const target = reached.value;
      const outbox = yield* Queue.unbounded<string>();
      const probes = yield* Queue.sliding<true>(1);
      const attaches = yield* Ref.make(0);
      const sockets = yield* Layer.build(
        TicketWebSocket(target, (failed) => access.report(key.brainId, failed))
      ).pipe(Effect.provideContext(outer));
      const socket = yield* Socket.makeWebSocket(
        Effect.map(screen.size, (size) => terminalUrlOf(target, key, size))
      ).pipe(Effect.provideContext(sockets));

      const queueInput = (data: string) =>
        Queue.offerAll(outbox, inputFrames(data));

      yield* Effect.forkScoped(Stream.runForEach(screen.input, queueInput));
      yield* Effect.forkScoped(
        Stream.runForEach(
          requests.typed(key.threadId, key.terminalId),
          queueInput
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

      const run = Effect.gen(function* () {
        let failures = 0;

        while (true) {
          const attachesBefore = yield* Ref.get(attaches);
          const exit = yield* Effect.exit(
            connectOnce({ socket, screen, outbox, probes, attaches, reports })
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
            return yield* finish(TerminalReport.Failed({ text: REFUSED_TEXT }));
          }

          if (outcome.at === "backoff") {
            yield* Effect.sleep(redialDelay(failures - 1));
          }
        }
      });

      yield* Effect.forkScoped(run);

      return Stream.fromQueue(reports);
    })
  );
