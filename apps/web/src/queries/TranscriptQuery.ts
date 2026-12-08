import { BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import { Socket } from "effect/socket";
import { Query } from "effect/ui";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainHttp } from "./BrainHttp.ts";
import type { BrainTarget } from "./BrainHttp.ts";
import {
  TicketWebSocket,
  UNAUTHORIZED_CLOSE,
  socketUrlOf,
} from "./TicketWebSocket.ts";
import { TranscriptPaging } from "./TranscriptPaging.ts";
import type { TranscriptSignal } from "./TranscriptPaging.ts";
import {
  applyEarlier,
  applyEvent,
  emptyTranscript,
  hasEarlier,
  TranscriptState,
} from "./TranscriptState.ts";
import type { TranscriptKey } from "./TranscriptState.ts";
import { HISTORY_PAGE_LIMIT, TranscriptEvent } from "./TranscriptWire.ts";

export const REDIAL_BASE = Duration.seconds(1);

export const REDIAL_CAP = Duration.seconds(30);

export const redialDelay = (failures: number): Duration.Duration =>
  Duration.min(
    Duration.times(REDIAL_BASE, 2 ** Math.min(failures, 16)),
    REDIAL_CAP
  );

const closedUnauthorized = (cause: Cause.Cause<unknown>): boolean =>
  Option.exists(
    Cause.findErrorOption(cause),
    (found) =>
      Socket.isSocketError(found) &&
      found.reason._tag === "SocketCloseError" &&
      found.reason.code === UNAUTHORIZED_CLOSE
  );

export class TranscriptUnavailable extends Schema.TaggedError<TranscriptUnavailable>()(
  "TranscriptUnavailable",
  {
    brainId: Schema.String,
    threadId: Schema.String,
    reason: Schema.Literals(["unknown_brain", "not_live"]),
  }
) {}

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(TranscriptEvent)
);

const textOf = (data: string | Uint8Array): string =>
  typeof data === "string" ? data : new TextDecoder().decode(data);

export const transcriptUrlOf = (
  target: BrainTarget,
  key: TranscriptKey
): string =>
  socketUrlOf(
    `${target.baseUrl}/api/threads/${encodeURIComponent(key.threadId)}/transcript`
  );

const readFrames = (
  socket: Socket.Socket,
  signals: Queue.Queue<TranscriptSignal>,
  failures: Ref.Ref<number>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const reader = yield* socket.reader;

      return yield* Effect.forever(
        Effect.flatMap(reader.pull, (frames) =>
          Effect.andThen(
            Ref.set(failures, 0),
            Queue.offerAll(
              signals,
              frames.map((data): TranscriptSignal => ({ _tag: "Frame", data }))
            )
          )
        )
      );
    })
  );

const pumpFrames = (
  socket: Socket.Socket,
  signals: Queue.Queue<TranscriptSignal>
) =>
  Effect.gen(function* () {
    const failures = yield* Ref.make(0);

    while (true) {
      const exit = yield* Effect.exit(readFrames(socket, signals, failures));

      if (Exit.isFailure(exit) && closedUnauthorized(exit.cause)) {
        yield* Effect.logDebug(
          "TranscriptQuery: the brain refused this device; the transcript stops dialing"
        );

        return;
      }

      yield* Effect.logDebug(
        "TranscriptQuery: the transcript socket closed; dialing again with a fresh ticket",
        exit
      );
      yield* Effect.sleep(redialDelay(yield* Ref.get(failures)));
      yield* Ref.update(failures, (count) => count + 1);
    }
  });

export class TranscriptQuery extends Query.StreamService<TranscriptQuery>()(
  "cairn/web/queries/TranscriptQuery",
  {
    args: { brainId: BrainId, threadId: ThreadId },
    success: TranscriptState,
    error: TranscriptUnavailable,
  }
) {
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;
      const paging = yield* TranscriptPaging;
      const outer = yield* Effect.context<BrainHttp>();

      const earlierOf = Effect.fnUntraced(function* (
        target: BrainTarget,
        state: TranscriptState
      ) {
        if (!hasEarlier(state)) {
          return state;
        }

        return yield* http
          .fetchTranscriptHistory(target, state.threadId, {
            beforeOffset: Option.some(state.entriesOffset),
            limit: Option.some(HISTORY_PAGE_LIMIT),
          })
          .pipe(
            Effect.map((window) => applyEarlier(state, window)),
            Effect.catchTag("BrainRequestFailed", (failed) =>
              Effect.logWarning(
                `TranscriptQuery: loading earlier entries failed (${failed.reason}); the transcript keeps what it holds`
              ).pipe(Effect.as(state))
            )
          );
      });

      const step = (target: BrainTarget) =>
        Effect.fnUntraced(function* (
          state: TranscriptState,
          signal: TranscriptSignal
        ) {
          if (signal._tag === "LoadEarlier") {
            const next = yield* earlierOf(target, state);

            return [next, next === state ? [] : [next]] as const;
          }

          return Option.match(decodeEvent(textOf(signal.data)), {
            onNone: () => [state, []] as const,
            onSome: (event) => {
              const next = applyEvent(state, event);

              return [next, [next]] as const;
            },
          });
        });

      return (key: TranscriptKey) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const target = yield* access.targetOf(key.brainId).pipe(
              Effect.mapError(
                (unavailable) =>
                  new TranscriptUnavailable({
                    brainId: key.brainId,
                    threadId: key.threadId,
                    reason: unavailable.reason,
                  })
              )
            );
            const signals = yield* Queue.unbounded<TranscriptSignal>();

            yield* paging.listen(key, signals);

            const sockets = yield* Layer.build(
              TicketWebSocket(target, (failed) =>
                access.report(key.brainId, failed)
              )
            ).pipe(Effect.provideContext(outer));
            const socket = yield* Socket.makeWebSocket(
              transcriptUrlOf(target, key)
            ).pipe(Effect.provideContext(sockets));

            yield* Effect.forkScoped(pumpFrames(socket, signals));

            return Stream.fromQueue(signals).pipe(
              Stream.mapAccumEffect(() => emptyTranscript(key), step(target))
            );
          })
        );
    })
  );

  static readonly layer = TranscriptQuery.layerNoDeps.pipe(
    Layer.provideMerge(TranscriptPaging.layer)
  );
}
