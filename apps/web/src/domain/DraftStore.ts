import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { AttachmentRef } from "@cairn/domain/Types";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Random,
  Result,
  Schema,
  Stream,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { ClientStorage } from "./ClientStorage.ts";

export const DRAFT_KEY_PREFIX = "cairn:draft:";

export const STASH_KEY = "cairn:stash:prompts";

export const STASH_LIMIT = 100;

export const draftKeyOf = (scope: string): string =>
  `${DRAFT_KEY_PREFIX}${scope}`;

export const Draft = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

export type Draft = typeof Draft.Type;

export const EMPTY_DRAFT: Draft = { text: "", attachments: [] };

export const HeldDraft = Schema.Struct({
  draft: Draft,
  uploading: Schema.Array(Schema.String),
});

export type HeldDraft = typeof HeldDraft.Type;

export const EMPTY_HELD: HeldDraft = { draft: EMPTY_DRAFT, uploading: [] };

export const StashEntry = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  stashedAt: Schema.Finite,
});

export type StashEntry = typeof StashEntry.Type;

export class StashNotSaved extends Schema.TaggedError<StashNotSaved>()(
  "StashNotSaved",
  {
    message: Schema.String,
    reason: Schema.Literals(["storage"]),
  }
) {}

export interface StoredChange {
  readonly key: string;
  readonly value: Option.Option<string>;
}

const storageEventsOf = (target: EventTarget): Stream.Stream<StoredChange> =>
  Stream.fromEventListener<StorageEvent>(target, "storage").pipe(
    Stream.filterMap((event) =>
      Result.fromNullishOr(event.key, () => event).pipe(
        Result.map((key) => ({
          key,
          value: Option.fromNullishOr(event.newValue),
        }))
      )
    )
  );

export const StoredChanges = Context.Reference<Stream.Stream<StoredChange>>(
  "cairn/web/domain/DraftStore/StoredChanges",
  {
    defaultValue: () =>
      "addEventListener" in globalThis
        ? storageEventsOf(globalThis)
        : Stream.never,
  }
);

const StoredDraftV2 = Schema.Struct({
  v: Schema.Literal(2),
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

const StoredDraftV3 = Schema.Struct({
  v: Schema.Literal(3),
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  uploading: Schema.Array(Schema.String),
  savedAt: Schema.Finite,
});

const StoredDraftJson = Schema.fromJsonString(
  Schema.Union([StoredDraftV3, StoredDraftV2])
);

const StoredDraftV2Json = Schema.fromJsonString(StoredDraftV2);

const StoredDraftV3Json = Schema.fromJsonString(StoredDraftV3);

const HeldDraftJson = Schema.fromJsonString(HeldDraft);

const StoredStashJson = Schema.fromJsonString(
  Schema.Struct({ v: Schema.Literal(1), entries: Schema.Array(StashEntry) })
);

const decodeStored = Schema.decodeOption(StoredDraftJson);

const encodeStoredV2 = Schema.encodeSync(StoredDraftV2Json);

const encodeStoredV3 = Schema.encodeSync(StoredDraftV3Json);

const decodeHeld = Schema.decodeOption(HeldDraftJson);

const encodeHeld = Schema.encodeSync(HeldDraftJson);

const decodeStash = Schema.decodeOption(StoredStashJson);

const encodeStash = Schema.encodeSync(StoredStashJson);

interface StampedDraft {
  readonly held: HeldDraft;
  readonly savedAt: number;
}

export const isEmptyDraft = (draft: Draft): boolean =>
  draft.text.trim() === "" && draft.attachments.length === 0;

export const isEmptyHeld = (held: HeldDraft): boolean =>
  isEmptyDraft(held.draft) && held.uploading.length === 0;

const stampedOf = (raw: string): StampedDraft =>
  Option.getOrElse(
    Option.map(decodeStored(raw), (stored) => ({
      held: {
        draft: { text: stored.text, attachments: stored.attachments },
        uploading: stored.v === 3 ? stored.uploading : [],
      },
      savedAt: stored.v === 3 ? stored.savedAt : 0,
    })),
    () => ({
      held: { draft: { text: raw, attachments: [] }, uploading: [] },
      savedAt: 0,
    })
  );

export const parseStoredHeld = (raw: string): Option.Option<HeldDraft> => {
  const { held } = stampedOf(raw);

  return isEmptyHeld(held) ? Option.none() : Option.some(held);
};

export const parseStoredDraft = (raw: string): Option.Option<Draft> =>
  Option.filter(
    Option.map(parseStoredHeld(raw), (held) => held.draft),
    (draft) => !isEmptyDraft(draft)
  );

export const storedDraftOf = (draft: Draft): string =>
  encodeStoredV2({ v: 2, text: draft.text, attachments: draft.attachments });

export const heldKeyOf = (held: HeldDraft): string => encodeHeld(held);

export const heldOfKey = (key: string): HeldDraft =>
  Option.getOrElse(decodeHeld(key), () => EMPTY_HELD);

export const sameHeld = (left: HeldDraft, right: HeldDraft): boolean =>
  heldKeyOf(left) === heldKeyOf(right);

export const joinedDraft = (held: Draft, added: Draft): Draft => {
  const known = new Set(held.attachments.map((ref) => ref.id));

  return {
    text: [held.text.trim(), added.text.trim()]
      .filter((text) => text !== "")
      .join("\n\n"),
    attachments: [
      ...held.attachments,
      ...added.attachments.filter((ref) => !known.has(ref.id)),
    ].slice(0, MAX_ATTACHMENTS_PER_MESSAGE),
  };
};

const entriesOf = (raw: string | undefined): ReadonlyArray<StashEntry> =>
  Option.getOrElse(
    Option.map(
      Option.flatMap(Option.fromUndefinedOr(raw), decodeStash),
      (stored) => stored.entries
    ),
    () => []
  );

interface Newest {
  readonly savedAt: number;
}

const newerOnly = (
  newest: Newest,
  change: Option.Option<StampedDraft>
): readonly [Newest, ReadonlyArray<HeldDraft>] =>
  Option.match(change, {
    onNone: () => [newest, [EMPTY_HELD]] as const,
    onSome: (stamped) =>
      stamped.savedAt < newest.savedAt
        ? ([newest, []] as const)
        : ([{ savedAt: stamped.savedAt }, [stamped.held]] as const),
  });

export class DraftStore extends Context.Service<
  DraftStore,
  {
    load(scope: string): Effect.Effect<Option.Option<Draft>>;
    save(scope: string, draft: Draft): Effect.Effect<void>;
    carry(from: string, to: string, draft: Draft): Effect.Effect<void>;
    restore(scope: string): Effect.Effect<Option.Option<HeldDraft>>;
    keep(scope: string, held: HeldDraft): Effect.Effect<void>;
    changes(scope: string): Stream.Stream<HeldDraft>;
    stash(
      scope: string,
      draft: Draft
    ): Effect.Effect<StashEntry, StashNotSaved>;
    readonly stashes: Effect.Effect<ReadonlyArray<StashEntry>>;
    unstash(
      id: string
    ): Effect.Effect<Option.Option<StashEntry>, StashNotSaved>;
    readonly stashChanges: Stream.Stream<ReadonlyArray<StashEntry>>;
  }
>()("cairn/web/domain/DraftStore") {
  static readonly layerNoDeps = Layer.effect(
    DraftStore,
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const stored = yield* StoredChanges;
      const stashed = yield* PubSub.unbounded<ReadonlyArray<StashEntry>>();

      const restore = (scope: string) =>
        store.get(draftKeyOf(scope)).pipe(
          Effect.map((raw) =>
            Option.flatMap(Option.fromUndefinedOr(raw), parseStoredHeld)
          ),
          Effect.orElseSucceed(() => Option.none<HeldDraft>())
        );

      const keep = Effect.fn("DraftStore.keep")(function* (
        scope: string,
        held: HeldDraft
      ) {
        const key = draftKeyOf(scope);
        const current = Option.getOrElse(
          yield* restore(scope),
          () => EMPTY_HELD
        );

        if (sameHeld(current, held)) {
          return;
        }

        if (isEmptyHeld(held)) {
          yield* store.remove(key).pipe(Effect.orElseSucceed(() => {}));

          return;
        }

        const savedAt = yield* Clock.currentTimeMillis;

        yield* store
          .set(
            key,
            encodeStoredV3({
              v: 3,
              text: held.draft.text,
              attachments: held.draft.attachments,
              uploading: held.uploading,
              savedAt,
            })
          )
          .pipe(Effect.orElseSucceed(() => {}));
      });

      const load = (scope: string) =>
        Effect.map(restore(scope), (held) =>
          Option.filter(
            Option.map(held, (found) => found.draft),
            (draft) => !isEmptyDraft(draft)
          )
        );

      const save = (scope: string, draft: Draft) =>
        keep(scope, { draft, uploading: [] });

      const carry = Effect.fn("DraftStore.carry")(function* (
        from: string,
        to: string,
        draft: Draft
      ) {
        const held = yield* load(to);

        yield* save(
          to,
          Option.match(held, {
            onNone: () => draft,
            onSome: (waiting) => joinedDraft(waiting, draft),
          })
        );
        yield* save(from, EMPTY_DRAFT);
      });

      const changes = (scope: string) =>
        stored.pipe(
          Stream.filter((change) => change.key === draftKeyOf(scope)),
          Stream.map((change) => Option.map(change.value, stampedOf)),
          Stream.mapAccum(() => ({ savedAt: 0 }), newerOnly)
        );

      const stashes = store.get(STASH_KEY).pipe(
        Effect.map(entriesOf),
        Effect.orElseSucceed((): ReadonlyArray<StashEntry> => [])
      );

      const written = (entries: ReadonlyArray<StashEntry>) =>
        store.set(STASH_KEY, encodeStash({ v: 1, entries })).pipe(
          Effect.mapError(
            () =>
              new StashNotSaved({
                message:
                  "The stash could not be written to this browser's storage, so the draft stays in the composer.",
                reason: "storage",
              })
          ),
          Effect.andThen(PubSub.publish(stashed, entries))
        );

      const stash = Effect.fn("DraftStore.stash")(function* (
        scope: string,
        draft: Draft
      ) {
        const stashedAt = yield* Clock.currentTimeMillis;
        const salt = yield* Random.nextIntBetween(0, 1_679_616);
        const entry: StashEntry = {
          id: `stash-${stashedAt.toString(36)}-${salt.toString(36)}`,
          scope,
          text: draft.text,
          attachments: draft.attachments,
          stashedAt,
        };
        const entries = yield* stashes;

        yield* written([entry, ...entries].slice(0, STASH_LIMIT));

        return entry;
      });

      const unstash = Effect.fn("DraftStore.unstash")(function* (id: string) {
        const entries = yield* stashes;
        const found = Option.fromUndefinedOr(
          entries.find((entry) => entry.id === id)
        );

        if (Option.isSome(found)) {
          yield* written(entries.filter((entry) => entry.id !== id));
        }

        return found;
      });

      const stashChanges = Stream.merge(
        Stream.fromPubSub(stashed),
        stored.pipe(
          Stream.filter((change) => change.key === STASH_KEY),
          Stream.map((change) => entriesOf(Option.getOrUndefined(change.value)))
        )
      );

      return DraftStore.of({
        load,
        save,
        carry,
        restore,
        keep,
        changes,
        stash,
        stashes,
        unstash,
        stashChanges,
      });
    })
  );

  static readonly layer = DraftStore.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = DraftStore.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}
