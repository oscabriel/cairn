import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import { TranscriptItem } from "@cairn/domain/wire/Transcript";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { emptyTranscript } from "../queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../queries/TranscriptState.ts";
import { BrainCatalog } from "./BrainCatalog.ts";
import { DeviceCacheStorage } from "./ClientStorage.ts";
import {
  shellKeyOf,
  THREAD_KEY_PREFIX,
  THREAD_META_KEY_PREFIX,
  threadKeyOf,
  threadMetaKeyOf,
} from "./ShellCache.ts";

export const THREAD_CACHE_MAX_THREADS = 20;

export const THREAD_CACHE_MAX_WINDOW_LENGTH = 2 * 1024 * 1024;

export const THREAD_CACHE_MAX_TOTAL_LENGTH = 12 * 1024 * 1024;

export const THREAD_CACHE_MAX_AGE = Duration.days(7);

const WINDOW_ENVELOPE_ROOM = 512;

export const CachedTranscript = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  entriesOffset: NonNegativeInt,
  activeEntries: NonNegativeInt,
  items: Schema.Array(TranscriptItem),
  savedAt: Schema.Finite,
});

export type CachedTranscript = typeof CachedTranscript.Type;

export const CachedTranscriptMeta = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  savedAt: Schema.Finite,
  length: NonNegativeInt,
});

export type CachedTranscriptMeta = typeof CachedTranscriptMeta.Type;

const CachedTranscriptJson = Schema.fromJsonString(
  Schema.toCodecJson(CachedTranscript)
);

const decodeCachedTranscript = Schema.decodeEffect(CachedTranscriptJson);

const encodeCachedTranscript = Schema.encodeEffect(CachedTranscriptJson);

const encodeItemJson = Schema.encodeOption(
  Schema.fromJsonString(Schema.toCodecJson(TranscriptItem))
);

const ShellThreads = Schema.fromJsonString(
  Schema.Struct({
    sidebar: Schema.Struct({
      threads: Schema.Array(Schema.Struct({ threadId: ThreadId })),
    }),
  })
);

const decodeShellThreads = Schema.decodeOption(ShellThreads);

const itemLengthOf = (item: TranscriptItem): number =>
  Option.match(encodeItemJson(item), {
    onNone: () => Number.POSITIVE_INFINITY,
    onSome: (text) => text.length + 1,
  });

export const newestThatFit = (
  items: ReadonlyArray<TranscriptItem>,
  budget: number
): ReadonlyArray<TranscriptItem> => {
  let used = 0;
  let kept = 0;

  for (const item of items.toReversed()) {
    const length = itemLengthOf(item);

    if (used + length > budget) {
      break;
    }

    used += length;
    kept += 1;
  }

  return items.slice(items.length - kept);
};

export const isFreshTranscript = (
  cached: { readonly savedAt: number },
  now: number
): boolean => now - cached.savedAt <= Duration.toMillis(THREAD_CACHE_MAX_AGE);

export const keptMetas = (
  metas: ReadonlyArray<CachedTranscriptMeta>
): ReadonlyArray<CachedTranscriptMeta> => {
  let total = 0;

  return metas
    .toSorted((left, right) => right.savedAt - left.savedAt)
    .filter((meta, index) => {
      if (
        index >= THREAD_CACHE_MAX_THREADS ||
        total + meta.length > THREAD_CACHE_MAX_TOTAL_LENGTH
      ) {
        return false;
      }

      total += meta.length;

      return true;
    });
};

const stateOf = (cached: CachedTranscript): TranscriptState => ({
  ...emptyTranscript(cached),
  entriesOffset: cached.entriesOffset,
  activeEntries: cached.activeEntries,
  items: cached.items,
});

export class ThreadCache extends Context.Service<
  ThreadCache,
  {
    window(key: TranscriptKey): Effect.Effect<Option.Option<TranscriptState>>;
    keep(state: TranscriptState): Effect.Effect<void>;
  }
>()("cairn/web/domain/ThreadCache") {
  static readonly layerNoDeps = Layer.effect(
    ThreadCache,
    Effect.gen(function* () {
      const raw = yield* KeyValueStore.KeyValueStore;
      const metas = KeyValueStore.toSchemaStore(raw, CachedTranscriptMeta);
      const catalog = yield* BrainCatalog;
      const writes = yield* Semaphore.make(1);

      const drop = (key: string) =>
        raw
          .remove(key)
          .pipe(
            Effect.catchTag("KeyValueStoreError", (failed) =>
              Effect.logDebug(
                `ThreadCache: ${key} was not removed (${failed.message})`
              )
            )
          );

      const forget = (key: TranscriptKey) =>
        Effect.andThen(
          drop(threadKeyOf(key.brainId, key.threadId)),
          drop(threadMetaKeyOf(key.brainId, key.threadId))
        );

      const usable = Effect.fnUntraced(function* (
        key: TranscriptKey,
        cached: CachedTranscript
      ) {
        const now = yield* Clock.currentTimeMillis;
        const paired = (yield* catalog.list).some(
          (entry) => entry.brainId === key.brainId
        );

        return (
          paired &&
          cached.brainId === key.brainId &&
          cached.threadId === key.threadId &&
          isFreshTranscript(cached, now)
        );
      });

      const window = Effect.fn("ThreadCache.window")(
        function* (key: TranscriptKey) {
          const text = Option.fromUndefinedOr(
            yield* raw.get(threadKeyOf(key.brainId, key.threadId))
          );

          if (Option.isNone(text)) {
            return Option.none<TranscriptState>();
          }

          const decoded = yield* decodeCachedTranscript(text.value).pipe(
            Effect.asSome,
            Effect.catchTag("SchemaError", (failed) =>
              Effect.as(
                Effect.logDebug(
                  `ThreadCache: the window of ${key.threadId} did not decode (${failed.message})`
                ),
                Option.none<CachedTranscript>()
              )
            )
          );

          if (Option.isNone(decoded) || !(yield* usable(key, decoded.value))) {
            yield* forget(key);

            return Option.none<TranscriptState>();
          }

          return Option.some(stateOf(decoded.value));
        },
        (effect, key) =>
          effect.pipe(
            Effect.catchTag("KeyValueStoreError", (failed) =>
              Effect.as(
                Effect.logDebug(
                  `ThreadCache: the window of ${key.threadId} was not read (${failed.message})`
                ),
                Option.none<TranscriptState>()
              )
            )
          )
      );

      const listedByShell = Effect.fnUntraced(function* (key: TranscriptKey) {
        const text = yield* raw.get(shellKeyOf(key.brainId)).pipe(
          Effect.map(Option.fromUndefinedOr),
          Effect.catchTag("KeyValueStoreError", () => Effect.succeedNone)
        );
        const shell = Option.flatMap(text, decodeShellThreads);

        return Option.match(shell, {
          onNone: () => true,
          onSome: ({ sidebar }) =>
            sidebar.threads.some((thread) => thread.threadId === key.threadId),
        });
      });

      const evict = Effect.gen(function* () {
        const keys = yield* raw.keys;
        const held = yield* Effect.forEach(
          keys.filter((key) => key.startsWith(THREAD_META_KEY_PREFIX)),
          (key) =>
            metas.get(key).pipe(
              Effect.catchTag("SchemaError", () =>
                Effect.succeed(Option.none<CachedTranscriptMeta>())
              ),
              Effect.map((meta) => ({ key, meta }))
            )
        );
        const kept = keptMetas(
          held.flatMap(({ meta }) => Option.toArray(meta))
        );
        const keptKeys = new Set(
          kept.flatMap((meta) => [
            threadKeyOf(meta.brainId, meta.threadId),
            threadMetaKeyOf(meta.brainId, meta.threadId),
          ])
        );

        yield* Effect.forEach(
          keys.filter(
            (key) =>
              (key.startsWith(THREAD_KEY_PREFIX) ||
                key.startsWith(THREAD_META_KEY_PREFIX)) &&
              !keptKeys.has(key)
          ),
          drop,
          { discard: true }
        );
      });

      const write = Effect.fnUntraced(function* (state: TranscriptState) {
        const items = newestThatFit(
          state.items,
          THREAD_CACHE_MAX_WINDOW_LENGTH - WINDOW_ENVELOPE_ROOM
        );
        const [first] = items;

        if (first === undefined || !(yield* listedByShell(state))) {
          yield* forget(state);

          return;
        }

        const savedAt = yield* Clock.currentTimeMillis;
        const text = yield* encodeCachedTranscript({
          brainId: state.brainId,
          threadId: state.threadId,
          entriesOffset:
            items.length === state.items.length
              ? state.entriesOffset
              : first.offset,
          activeEntries: state.activeEntries,
          items,
          savedAt,
        });

        if (text.length > THREAD_CACHE_MAX_WINDOW_LENGTH) {
          yield* forget(state);

          return;
        }

        yield* raw.set(threadKeyOf(state.brainId, state.threadId), text);
        yield* metas.set(threadMetaKeyOf(state.brainId, state.threadId), {
          brainId: state.brainId,
          threadId: state.threadId,
          savedAt,
          length: text.length,
        });
        yield* evict;
      });

      const keep = Effect.fn("ThreadCache.keep")(
        function* (state: TranscriptState) {
          yield* writes.withPermit(write(state));
        },
        (effect, state) =>
          effect.pipe(
            Effect.catchTags({
              KeyValueStoreError: (failed) =>
                Effect.logDebug(
                  `ThreadCache: the window of ${state.threadId} was not written (${failed.message})`
                ),
              SchemaError: (failed) =>
                Effect.logWarning(
                  `ThreadCache: the window of ${state.threadId} did not encode (${failed.message})`
                ),
            })
          )
      );

      return ThreadCache.of({ window, keep });
    })
  );

  static readonly layer = ThreadCache.layerNoDeps.pipe(
    Layer.provide(DeviceCacheStorage)
  );

  static readonly layerTest = ThreadCache.layerNoDeps.pipe(
    Layer.provide(
      Layer.merge(KeyValueStore.layerMemory, BrainCatalog.layerTest)
    )
  );
}
