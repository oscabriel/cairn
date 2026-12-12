import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Ref, Schema, Stream } from "effect";
import { Subscription } from "effect/ui";

import { Place } from "../../timeline/list/Model.ts";
import type { Model as ListModel } from "../../timeline/list/Model.ts";

export const REMEMBERED_THREADS = 50;

const Keys = Schema.Array(Schema.String);

export const RememberedThread = Schema.Struct({
  place: Place,
  expandedTurns: Keys,
  expandedGroups: Keys,
  expandedItems: Keys,
  expandedMessages: Keys,
  wrapped: Keys,
  findQuery: Schema.String,
});

export type RememberedThread = typeof RememberedThread.Type;

export interface ThreadPlaceState {
  readonly list: ListModel;
  readonly expandedTurns: ReadonlyArray<string>;
  readonly expandedGroups: ReadonlyArray<string>;
  readonly expandedItems: ReadonlyArray<string>;
  readonly expandedMessages: ReadonlyArray<string>;
  readonly wrapped: ReadonlyArray<string>;
  readonly findOpen: boolean;
  readonly findQuery: string;
}

const rememberedPlace = (place: Place): Place =>
  Place.match(place, {
    End: () => Place.End(),
    Anchored: () => Place.End(),
    Row: ({ key, offset }) =>
      key === "" ? Place.End() : Place.Row({ key, offset: Math.round(offset) }),
  });

export const rememberedOf = (state: ThreadPlaceState): RememberedThread => ({
  place: rememberedPlace(state.list.place),
  expandedTurns: state.expandedTurns,
  expandedGroups: state.expandedGroups,
  expandedItems: state.expandedItems,
  expandedMessages: state.expandedMessages,
  wrapped: state.wrapped,
  findQuery: state.findOpen ? state.findQuery : "",
});

const joined = (
  held: ReadonlyArray<string>,
  remembered: ReadonlyArray<string>
): ReadonlyArray<string> => [
  ...held,
  ...remembered.filter((key) => !held.includes(key)),
];

export const restoredList = (
  list: ListModel,
  place: Place,
  shows: (key: string) => boolean
): ListModel =>
  Place.match(place, {
    End: () => list,
    Anchored: () => list,
    Row: (row) =>
      shows(row.key)
        ? {
            ...list,
            place: Place.Row({ key: row.key, offset: row.offset }),
            jumpSeq: list.jumpSeq + 1,
          }
        : list,
  });

export const restoredFrom = <State extends ThreadPlaceState>(
  state: State,
  remembered: RememberedThread
): State => ({
  ...state,
  expandedTurns: joined(state.expandedTurns, remembered.expandedTurns),
  expandedGroups: joined(state.expandedGroups, remembered.expandedGroups),
  expandedItems: joined(state.expandedItems, remembered.expandedItems),
  expandedMessages: joined(state.expandedMessages, remembered.expandedMessages),
  wrapped: joined(state.wrapped, remembered.wrapped),
  findOpen: state.findOpen || remembered.findQuery !== "",
  findQuery: state.findOpen ? state.findQuery : remembered.findQuery,
});

const memoryKeyOf = (brainId: BrainId, threadId: ThreadId): string =>
  `${brainId}\n${threadId}`;

const rememberedIn = (
  held: ReadonlyMap<string, RememberedThread>,
  key: string,
  remembered: RememberedThread
): ReadonlyMap<string, RememberedThread> => {
  const kept = [...held].filter(([at]) => at !== key);

  return new Map(
    [...kept, [key, remembered] as const].slice(-REMEMBERED_THREADS)
  );
};

export class ThreadMemory extends Context.Service<
  ThreadMemory,
  {
    recall(
      brainId: BrainId,
      threadId: ThreadId
    ): Effect.Effect<Option.Option<RememberedThread>>;
    remember(
      brainId: BrainId,
      threadId: ThreadId,
      remembered: RememberedThread
    ): Effect.Effect<void>;
  }
>()("cairn/web/features/thread/ThreadMemory") {
  static readonly layer = Layer.effect(
    ThreadMemory,
    Effect.gen(function* () {
      const held = yield* Ref.make<ReadonlyMap<string, RememberedThread>>(
        new Map()
      );

      const recall = Effect.fn("ThreadMemory.recall")(function* (
        brainId: BrainId,
        threadId: ThreadId
      ) {
        const threads = yield* Ref.get(held);

        return Option.fromUndefinedOr(
          threads.get(memoryKeyOf(brainId, threadId))
        );
      });

      const remember = Effect.fn("ThreadMemory.remember")(function* (
        brainId: BrainId,
        threadId: ThreadId,
        remembered: RememberedThread
      ) {
        yield* Ref.update(held, (threads) =>
          rememberedIn(threads, memoryKeyOf(brainId, threadId), remembered)
        );
      });

      return ThreadMemory.of({ recall, remember });
    })
  );
}

export const recallThread = <Msg>(
  brainId: BrainId,
  threadId: ThreadId,
  toMessage: (remembered: Option.Option<RememberedThread>) => Msg
) =>
  Subscription.make("thread-recall", [brainId, threadId], () =>
    Stream.fromEffect(
      ThreadMemory.use((memory) => memory.recall(brainId, threadId))
    ).pipe(Stream.map(toMessage))
  );

const placeDeps = (place: Place): ReadonlyArray<string | number> =>
  Place.match(place, {
    End: () => ["End", "", 0],
    Anchored: ({ key, offset }) => ["Anchored", key, offset],
    Row: ({ key, offset }) => ["Row", key, offset],
  });

export const rememberThread = (
  brainId: BrainId,
  threadId: ThreadId,
  remembered: RememberedThread
) =>
  Subscription.make(
    "thread-remember",
    [
      brainId,
      threadId,
      ...placeDeps(remembered.place),
      remembered.expandedTurns.join("\n"),
      remembered.expandedGroups.join("\n"),
      remembered.expandedItems.join("\n"),
      remembered.expandedMessages.join("\n"),
      remembered.wrapped.join("\n"),
      remembered.findQuery,
    ],
    () =>
      Stream.fromEffect(
        ThreadMemory.use((memory) =>
          memory.remember(brainId, threadId, remembered)
        )
      ).pipe(Stream.drain)
  );
