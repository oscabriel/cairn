import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";

import type { PiDurableError } from "../pi/Durable.ts";
import { LiveDelta, TranscriptHub } from "./TranscriptHub.ts";
import {
  historyOf,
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
  Schema.TaggedStruct("Appended", { item: TranscriptItem }),
  Schema.TaggedStruct("Live", { delta: LiveDelta }),
  Schema.TaggedStruct("Heartbeat", {}),
]);

export type TranscriptEvent = typeof TranscriptEvent.Type;

export interface HistoryRequest {
  readonly beforeOffset: number;
  readonly limit: number;
}

export class TranscriptPolicy extends Context.Reference<WindowPolicy>(
  "cairn/harness/transcript/TranscriptStream/TranscriptPolicy",
  { defaultValue: () => WINDOW_POLICY }
) {}

const liveEvent = (delta: LiveDelta): TranscriptEvent => ({
  _tag: "Live",
  delta,
});

interface Cursor {
  offset: number;
  lastEntryId: number;
}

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

        return historyOf(entries, request.beforeOffset, request.limit);
      });

      const snapshotEvent = Effect.fnUntraced(function* (
        conversationId: ConversationId,
        cursor: Cursor
      ) {
        const entries = yield* source.activeEntries(conversationId);

        cursor.offset = entries.length;
        cursor.lastEntryId = entries.at(-1)?.id ?? cursor.lastEntryId;

        return Option.some<TranscriptEvent>({
          _tag: "Snapshot",
          window: windowOf(entries, policy),
        });
      });

      const durableEvent = (
        conversationId: ConversationId,
        cursor: Cursor,
        entry: EntryRecord
      ): Effect.Effect<Option.Option<TranscriptEvent>, PiDurableError> => {
        if (entry.id <= cursor.lastEntryId) {
          return Effect.succeedNone;
        }

        if (entry.head !== undefined) {
          return snapshotEvent(conversationId, cursor);
        }

        const { offset } = cursor;

        cursor.offset += 1;
        cursor.lastEntryId = entry.id;

        return Effect.succeed(
          Option.map(projectEntry(entry, offset), (item): TranscriptEvent => ({
            _tag: "Appended",
            item,
          }))
        );
      };

      const stream = (conversationId: ConversationId) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const live = yield* hub.subscribe(conversationId);
            const appended = yield* source.appended(conversationId);
            const cursor: Cursor = { offset: 0, lastEntryId: -1 };
            const first = yield* snapshotEvent(conversationId, cursor);
            const tokens = yield* source.liveTokens(conversationId);

            const durableEvents = appended.pipe(
              Stream.mapEffect((entry) =>
                durableEvent(conversationId, cursor, entry)
              ),
              Stream.flatMap((event) =>
                Stream.fromIterable(Option.toArray(event))
              )
            );

            const liveEvents = Stream.merge(live, tokens.deltas).pipe(
              Stream.map(liveEvent)
            );

            return Stream.concat(
              Stream.fromIterable([
                ...Option.toArray(first),
                ...tokens.caughtUp.map(liveEvent),
              ]),
              Stream.merge(durableEvents, liveEvents)
            );
          })
        );

      return TranscriptStream.of({ window, history, stream });
    })
  );
}
