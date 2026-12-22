import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { TranscriptFrame } from "@cairn/domain/wire/Transcript";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Result,
  Schema,
  Stream,
} from "effect";
import { Socket } from "effect/socket";
import { Query } from "effect/ui";

import { ThreadCache } from "../domain/ThreadCache.ts";
import { BrainAccess } from "./BrainAccess.ts";
import { BrainHttp, HISTORY_PAGE_LIMIT } from "./BrainHttp.ts";
import type { BrainRequestFailed, BrainTarget } from "./BrainHttp.ts";
import { ConnectionWake } from "./ConnectionSupervisor.ts";
import { reloadIfStale } from "./PageBuild.ts";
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
  hasLiveContent,
  resumePointOf,
  TranscriptState,
} from "./TranscriptState.ts";
import type { ResumePoint, TranscriptKey } from "./TranscriptState.ts";

export const REDIAL_BASE = Duration.seconds(1);

export const REDIAL_CAP = Duration.seconds(30);

export const SILENCE_LIMIT = Duration.seconds(35);

export const PROBE_WINDOW = Duration.millis(2500);

export const PROBE_FRAME = "ping";

export const SAVE_QUIET = Duration.seconds(2);

export const BUILD_CHECK_AFTER_FAILURES = 2;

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
    reason: Schema.Literals(["unknown_brain", "not_live", "thread_missing"]),
  }
) {}

export class TranscriptSocketSilent extends Schema.TaggedError<TranscriptSocketSilent>()(
  "TranscriptSocketSilent",
  { reason: Schema.Literals(["no_frames", "probe_unanswered"]) }
) {}

const SILENCE_NOTE: Readonly<Record<TranscriptSocketSilent["reason"], string>> =
  {
    no_frames:
      "TranscriptQuery: the transcript socket carried no frame within the silence limit; dialing a replacement",
    probe_unanswered:
      "TranscriptQuery: the transcript socket did not answer a probe while the brain answers whoami; dialing a replacement",
  };

const UNDECODED_NOTE =
  "TranscriptQuery: a transcript frame did not decode and was skipped; this page may be older than the brain, and later such frames are skipped without a note";

const noteUndecoded = Effect.fnUntraced(function* (
  undecoded: Ref.Ref<boolean>
) {
  if (!(yield* Ref.getAndSet(undecoded, true))) {
    yield* Effect.logWarning(UNDECODED_NOTE);
  }
});

const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(TranscriptFrame)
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

export const resumeUrlOf = (
  target: BrainTarget,
  key: TranscriptKey,
  from: Option.Option<ResumePoint>
): string => {
  const url = new URL(transcriptUrlOf(target, key));

  if (Option.isSome(from)) {
    url.searchParams.set("afterEntryId", String(from.value.afterEntryId));
    url.searchParams.set("afterOffset", String(from.value.afterOffset));
  }

  return url.toString();
};

interface Heard {
  readonly frames: number;
  readonly at: number;
}

interface Liveness {
  readonly probes: Queue.Dequeue<true>;
  readonly brainAnswers: Effect.Effect<boolean>;
  readonly dialsFailing: Effect.Effect<void>;
  readonly threadMissing: Effect.Effect<boolean>;
}

export type DialingEnd = "refused" | "thread_missing";

export const missingThreadOf = (failed: BrainRequestFailed): boolean =>
  Option.contains(failed.status, 404) &&
  Option.contains(failed.code, "not_found");

const readFrames = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  signals: Queue.Queue<TranscriptSignal>,
  failures: Ref.Ref<number>,
  framed: Ref.Ref<boolean>,
  liveness: Liveness
) {
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const heard = yield* Ref.make<Heard>({
    frames: 0,
    at: yield* Clock.currentTimeMillis,
  });

  const read = Effect.forever(
    Effect.gen(function* () {
      const frames = yield* reader.pull;
      const at = yield* Clock.currentTimeMillis;

      yield* Ref.update(heard, (last) => ({
        frames: last.frames + frames.length,
        at,
      }));
      yield* Ref.set(failures, 0);
      yield* Ref.set(framed, true);
      yield* Queue.offerAll(
        signals,
        frames.map((data): TranscriptSignal => ({ _tag: "Frame", data }))
      );
    })
  );

  const watch = Effect.gen(function* () {
    while (true) {
      const { at } = yield* Ref.get(heard);
      const now = yield* Clock.currentTimeMillis;
      const left = at + Duration.toMillis(SILENCE_LIMIT) - now;

      if (left <= 0) {
        return yield* new TranscriptSocketSilent({ reason: "no_frames" });
      }

      yield* Effect.sleep(Duration.millis(left));
    }
  });

  const probe = Effect.gen(function* () {
    while (true) {
      yield* Queue.take(liveness.probes);

      const before = yield* Ref.get(heard);

      yield* writer.write(PROBE_FRAME);

      const [answers] = yield* Effect.all(
        [liveness.brainAnswers, Effect.sleep(PROBE_WINDOW)],
        { concurrency: 2 }
      );
      const after = yield* Ref.get(heard);

      if (answers && after.frames === before.frames) {
        return yield* new TranscriptSocketSilent({
          reason: "probe_unanswered",
        });
      }
    }
  });

  return yield* Effect.raceAllFirst([read, watch, probe]);
}, Effect.scoped);

const pumpFrames = (
  socket: Socket.Socket,
  signals: Queue.Queue<TranscriptSignal>,
  liveness: Liveness
): Effect.Effect<DialingEnd> =>
  Effect.gen(function* () {
    const failures = yield* Ref.make(0);

    while (true) {
      const framed = yield* Ref.make(false);
      const exit = yield* Effect.exit(
        readFrames(socket, signals, failures, framed, liveness).pipe(
          Effect.catchTag("TranscriptSocketSilent", (silent) =>
            Effect.succeed(silent.reason)
          )
        )
      );

      if (Exit.isSuccess(exit)) {
        yield* Effect.logDebug(SILENCE_NOTE[exit.value]);

        continue;
      }

      if (closedUnauthorized(exit.cause)) {
        yield* Effect.logDebug(
          "TranscriptQuery: the brain refused this device; the transcript stops dialing"
        );

        return "refused";
      }

      if (!(yield* Ref.get(framed)) && (yield* liveness.threadMissing)) {
        yield* Effect.logDebug(
          "TranscriptQuery: the brain has no such thread; the transcript stops dialing"
        );

        return "thread_missing";
      }

      yield* Effect.logDebug(
        "TranscriptQuery: the transcript socket closed; dialing again with a fresh ticket",
        exit
      );
      const failed = yield* Ref.updateAndGet(failures, (count) => count + 1);
      const delay = redialDelay(failed - 1);

      yield* Effect.all(
        [
          failed >= BUILD_CHECK_AFTER_FAILURES
            ? Effect.timeoutOrElse(liveness.dialsFailing, {
                duration: delay,
                orElse: () => Effect.void,
              })
            : Effect.void,
          Effect.sleep(delay),
        ],
        { concurrency: 2, discard: true }
      );
    }
  });

const keepWhenQuiet = Effect.fnUntraced(function* (
  kicks: Queue.Dequeue<true>,
  save: Effect.Effect<void>
) {
  while (true) {
    yield* Queue.take(kicks);

    let settling = true;

    while (settling) {
      yield* Effect.sleep(SAVE_QUIET);
      settling = Option.isSome(yield* Queue.poll(kicks));
    }

    yield* save;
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
      const wake = yield* ConnectionWake;
      const cache = yield* ThreadCache;

      const pageBefore = (
        target: BrainTarget,
        state: TranscriptState,
        through: Option.Option<number>
      ) =>
        http
          .fetchTranscriptHistory(target, state.threadId, {
            beforeOffset: Option.some(state.entriesOffset),
            limit: Option.some(HISTORY_PAGE_LIMIT),
            through,
          })
          .pipe(Effect.map((window) => applyEarlier(state, window)));

      const earlierThrough = Effect.fnUntraced(function* (
        target: BrainTarget,
        state: TranscriptState,
        through: Option.Option<number>
      ) {
        let current = state;

        do {
          const before = current.entriesOffset;
          const next = yield* Effect.result(
            pageBefore(target, current, through)
          );

          if (Result.isFailure(next)) {
            yield* Effect.logWarning(
              `TranscriptQuery: loading earlier entries failed (${next.failure.reason}); the transcript keeps what it holds`
            );

            return [state, "failed"] as const;
          }

          current = next.success;

          if (current.entriesOffset >= before) {
            break;
          }
        } while (
          hasEarlier(current) &&
          Option.exists(through, (offset) => current.entriesOffset > offset)
        );

        return [current, "loaded"] as const;
      });

      const earlierOf = Effect.fnUntraced(function* (
        target: BrainTarget,
        state: TranscriptState,
        through: Option.Option<number>
      ) {
        if (
          !hasEarlier(state) ||
          Option.exists(through, (offset) => state.entriesOffset <= offset)
        ) {
          return [state, "nothing"] as const;
        }

        return yield* earlierThrough(target, state, through);
      });

      const step = (
        target: BrainTarget,
        synced: Ref.Ref<boolean>,
        undecoded: Ref.Ref<boolean>
      ) =>
        Effect.fnUntraced(function* (
          state: TranscriptState,
          signal: TranscriptSignal
        ) {
          if (signal._tag === "LoadEarlier") {
            const [next, outcome] = yield* earlierOf(
              target,
              state,
              signal.through
            );

            yield* Deferred.succeed(signal.outcome, outcome);

            return [next, next === state ? [] : [next]] as const;
          }

          return yield* Option.match(decodeFrame(textOf(signal.data)), {
            onNone: () =>
              Effect.as(noteUndecoded(undecoded), [state, []] as const),
            onSome: (event) => {
              if (event._tag === "Heartbeat") {
                return Effect.succeed([state, []] as const);
              }

              const next = applyEvent(state, event);

              return Effect.as(
                event._tag === "Snapshot" || event._tag === "Batch"
                  ? Ref.set(synced, true)
                  : Effect.void,
                [next, [next]] as const
              );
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
            const cached = yield* cache.window(key);
            const resumeFrom = yield* Ref.make(
              Option.flatMap(cached, resumePointOf)
            );
            const signals = yield* Queue.unbounded<TranscriptSignal>();

            yield* paging.listen(key, signals);

            const sockets = yield* Layer.build(
              TicketWebSocket(target, (failed) =>
                access.report(key.brainId, failed)
              )
            ).pipe(Effect.provideContext(outer));
            const socket = yield* Socket.makeWebSocket(
              Effect.map(Ref.get(resumeFrom), (from) =>
                resumeUrlOf(target, key, from)
              )
            ).pipe(Effect.provideContext(sockets));

            const probes = yield* Queue.sliding<true>(1);
            const missing = yield* Deferred.make<
              never,
              TranscriptUnavailable
            >();

            yield* Stream.runForEach(wake, () =>
              Queue.offer(probes, true)
            ).pipe(Effect.forkScoped);
            yield* Effect.forkScoped(
              pumpFrames(socket, signals, {
                probes,
                brainAnswers: Effect.isSuccess(http.whoami(target)),
                dialsFailing: http.fetchHealth(target).pipe(
                  Effect.flatMap((health) => reloadIfStale(target, health)),
                  Effect.catchTag("BrainRequestFailed", (failed) =>
                    Effect.logDebug(
                      `TranscriptQuery: the brain did not say which web build it serves (${failed.reason})`
                    )
                  )
                ),
                threadMissing: http
                  .fetchTranscriptHistory(target, key.threadId, {
                    beforeOffset: Option.some(0),
                    limit: Option.some(1),
                    through: Option.none(),
                  })
                  .pipe(
                    Effect.as(false),
                    Effect.catchTag("BrainRequestFailed", (failed) =>
                      Effect.succeed(missingThreadOf(failed))
                    )
                  ),
              }).pipe(
                Effect.flatMap((end) =>
                  end === "thread_missing"
                    ? Deferred.fail(
                        missing,
                        new TranscriptUnavailable({
                          brainId: key.brainId,
                          threadId: key.threadId,
                          reason: "thread_missing",
                        })
                      )
                    : Effect.void
                )
              )
            );

            const synced = yield* Ref.make(false);
            const undecoded = yield* Ref.make(false);
            const latest = yield* Ref.make(Option.none<TranscriptState>());
            const saved = yield* Ref.make(
              Option.map(cached, (state) => state.items)
            );
            const kicks = yield* Queue.sliding<true>(1);
            const saveLatest = Effect.fnUntraced(function* (
              settledOnly: boolean
            ) {
              const state = yield* Ref.get(latest);
              const last = yield* Ref.get(saved);

              if (
                Option.isNone(state) ||
                Option.exists(last, (items) => items === state.value.items) ||
                (settledOnly && hasLiveContent(state.value.live))
              ) {
                return;
              }

              yield* Ref.set(saved, Option.some(state.value.items));
              yield* cache.keep(state.value);
            });
            const note = Effect.fnUntraced(function* (state: TranscriptState) {
              if (!(yield* Ref.get(synced))) {
                return;
              }

              yield* Ref.set(latest, Option.some(state));

              if (!hasLiveContent(state.live)) {
                yield* Queue.offer(kicks, true);
              }
            });

            yield* Effect.forkScoped(keepWhenQuiet(kicks, saveLatest(true)));
            yield* Effect.addFinalizer(() => saveLatest(false));

            return Stream.concat(
              Stream.fromIterable(Option.toArray(cached)),
              Stream.fromQueue(signals).pipe(
                Stream.mapAccumEffect(
                  () => Option.getOrElse(cached, () => emptyTranscript(key)),
                  step(target, synced, undecoded)
                ),
                Stream.tap((state) =>
                  Ref.set(resumeFrom, resumePointOf(state))
                ),
                Stream.tap(note)
              )
            ).pipe(Stream.interruptWhen(Deferred.await(missing)));
          })
        );
    })
  );

  static readonly layer = TranscriptQuery.layerNoDeps.pipe(
    Layer.provideMerge(TranscriptPaging.layer),
    Layer.provide(ThreadCache.layer)
  );
}
