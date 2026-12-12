import { NonNegativeInt } from "@cairn/domain/Types";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Schema, Sink, Stream } from "effect";

import type { PiDurableError } from "../pi/Durable.ts";
import { EMPTY_QUEUE, QueueState } from "./QueueState.ts";
import { LiveDelta, TranscriptHub } from "./TranscriptHub.ts";
import {
  historyOf,
  itemBytes,
  projectEntry,
  TranscriptItem,
  TranscriptWindow,
  windowOf,
  WINDOW_POLICY,
} from "./TranscriptProjection.ts";
import type { WindowPolicy } from "./TranscriptProjection.ts";
import { TranscriptSource } from "./TranscriptSource.ts";

export const TranscriptEvent = Schema.Union([
  Schema.TaggedStruct("Snapshot", { window: TranscriptWindow }),
  Schema.TaggedStruct("Batch", {
    activeEntries: NonNegativeInt,
    items: Schema.Array(TranscriptItem),
  }),
  Schema.TaggedStruct("Appended", { item: TranscriptItem }),
  Schema.TaggedStruct("Live", { delta: LiveDelta }),
  Schema.TaggedStruct("Queue", QueueState.fields),
  Schema.TaggedStruct("Heartbeat", {}),
]);

export type TranscriptEvent = typeof TranscriptEvent.Type;

export interface HistoryRequest {
  readonly beforeOffset: number;
  readonly limit: number;
  readonly through: Option.Option<number>;
}

export interface ResumePoint {
  readonly afterEntryId: number;
  readonly afterOffset: number;
}

export const missedSince = (
  entries: ReadonlyArray<EntryRecord>,
  from: ResumePoint,
  policy: WindowPolicy = WINDOW_POLICY
): Option.Option<ReadonlyArray<TranscriptItem>> => {
  if (
    entries[from.afterOffset]?.id !== from.afterEntryId ||
    entries.some(
      (entry) => entry.head !== undefined && entry.id > from.afterEntryId
    )
  ) {
    return Option.none();
  }

  const start = from.afterOffset + 1;
  const missed = entries.slice(start);

  if (missed.length > policy.maxEntries) {
    return Option.none();
  }

  const items = missed.flatMap((entry, index) =>
    Option.toArray(projectEntry(entry, start + index))
  );
  const bytes = items.reduce((total, item) => total + itemBytes(item), 0);

  return bytes > policy.maxBytes ? Option.none() : Option.some(items);
};

export class TranscriptPolicy extends Context.Reference<WindowPolicy>(
  "cairn/harness/transcript/TranscriptStream/TranscriptPolicy",
  { defaultValue: () => WINDOW_POLICY }
) {}

const liveEvent = (delta: LiveDelta): TranscriptEvent => ({
  _tag: "Live",
  delta,
});

const queueEvent = (queue: QueueState): TranscriptEvent => ({
  _tag: "Queue",
  items: queue.items,
  held: queue.held,
});

interface Cursor {
  offset: number;
  lastEntryId: number;
  queue: QueueState;
}

const queueAfterSnapshot = (cursor: Cursor): ReadonlyArray<TranscriptEvent> =>
  cursor.queue.items.length === 0 ? [] : [queueEvent(cursor.queue)];

export class TranscriptStream extends Context.Service<
  TranscriptStream,
  {
    window(
      conversationId: ConversationId
    ): Effect.Effect<TranscriptWindow, PiDurableError>;
    history(
      conversationId: ConversationId,
      request: HistoryRequest
    ): Effect.Effect<TranscriptWindow, PiDurableError>;
    stream(
      conversationId: ConversationId
    ): Stream.Stream<TranscriptEvent, PiDurableError>;
    resume(
      conversationId: ConversationId,
      from: Option.Option<ResumePoint>
    ): Stream.Stream<TranscriptEvent, PiDurableError>;
  }
>()("cairn/harness/transcript/TranscriptStream") {
  static readonly layerNoDeps = Layer.effect(
    TranscriptStream,
    Effect.gen(function* () {
      const hub = yield* TranscriptHub;
      const source = yield* TranscriptSource;
      const policy = yield* TranscriptPolicy;

      const window = Effect.fn("TranscriptStream.window")(function* (
        conversationId: ConversationId
      ) {
        const entries = yield* source.activeEntries(conversationId);

        return windowOf(entries, policy);
      });

      const history = Effect.fn("TranscriptStream.history")(function* (
        conversationId: ConversationId,
        request: HistoryRequest
      ) {
        const entries = yield* source.activeEntries(conversationId);

        return historyOf(
          entries,
          request.beforeOffset,
          request.limit,
          request.through
        );
      });

      const openingEvents = Effect.fnUntraced(function* (
        conversationId: ConversationId,
        cursor: Cursor,
        from: Option.Option<ResumePoint>
      ) {
        const entries = yield* source.activeEntries(conversationId);
        const missed = Option.flatMap(from, (point) =>
          missedSince(entries, point, policy)
        );

        cursor.offset = entries.length;
        cursor.lastEntryId = entries.at(-1)?.id ?? cursor.lastEntryId;

        const opening = Option.match(missed, {
          onNone: (): TranscriptEvent => ({
            _tag: "Snapshot",
            window: windowOf(entries, policy),
          }),
          onSome: (items): TranscriptEvent => ({
            _tag: "Batch",
            activeEntries: entries.length,
            items,
          }),
        });

        return [
          opening,
          ...queueAfterSnapshot(cursor),
        ] satisfies ReadonlyArray<TranscriptEvent>;
      });

      const snapshotEvents = (conversationId: ConversationId, cursor: Cursor) =>
        openingEvents(conversationId, cursor, Option.none());

      const durableEvents = (
        conversationId: ConversationId,
        cursor: Cursor,
        entry: EntryRecord
      ): Effect.Effect<ReadonlyArray<TranscriptEvent>, PiDurableError> => {
        if (entry.id <= cursor.lastEntryId) {
          return Effect.succeed([]);
        }

        if (entry.head !== undefined) {
          return snapshotEvents(conversationId, cursor);
        }

        const { offset } = cursor;

        cursor.offset += 1;
        cursor.lastEntryId = entry.id;

        return Effect.succeed(
          Option.toArray(
            Option.map(
              projectEntry(entry, offset),
              (item): TranscriptEvent => ({ _tag: "Appended", item })
            )
          )
        );
      };

      const resume = (
        conversationId: ConversationId,
        from: Option.Option<ResumePoint>
      ) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const live = yield* hub.subscribe(conversationId);
            const appended = yield* source.appended(conversationId);
            const [queued, queueChanges] = yield* Stream.peel(
              yield* source.queue(conversationId),
              Sink.head()
            );
            const cursor: Cursor = {
              offset: 0,
              lastEntryId: -1,
              queue: Option.getOrElse(queued, () => EMPTY_QUEUE),
            };
            const first = yield* openingEvents(conversationId, cursor, from);
            const tokens = yield* source.liveTokens(conversationId);

            const entryEvents = appended.pipe(
              Stream.mapEffect((entry) =>
                durableEvents(conversationId, cursor, entry)
              ),
              Stream.flatMap((events) => Stream.fromIterable(events))
            );

            const liveEvents = Stream.merge(live, tokens.deltas).pipe(
              Stream.map(liveEvent)
            );

            const queueEvents = queueChanges.pipe(
              Stream.map((queue) => {
                cursor.queue = queue;

                return queueEvent(queue);
              })
            );

            return Stream.concat(
              Stream.fromIterable([
                ...first,
                ...tokens.caughtUp.map(liveEvent),
              ]),
              Stream.mergeAll([entryEvents, liveEvents, queueEvents], {
                concurrency: "unbounded",
              })
            );
          })
        );

      const stream = (conversationId: ConversationId) =>
        resume(conversationId, Option.none());

      return TranscriptStream.of({ window, history, stream, resume });
    })
  );
}
