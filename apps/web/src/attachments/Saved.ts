import { AttachmentRef } from "@cairn/protocol/Attachments";
import { Array, Clock, Effect, Option, Record, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import {
  applyListChanges,
  listChanges,
  loadShared,
  mergeList,
  mergeStored,
  unreadId,
} from "../storage/TabChanges.ts";
import type {
  LastRead,
  ListChanges,
  Persisted,
  Stored,
  Synced,
} from "../storage/TabChanges.ts";

export const SAVED_ATTACHMENTS_KEY = "cairn:composer-attachments:v1";

export const SavedAttachments = Schema.Record(
  Schema.String,
  Schema.Array(AttachmentRef)
);

export type SavedAttachments = typeof SavedAttachments.Type;

export const SAVED_TIMES_KEY = "cairn:composer-attachment-times:v1";

export const RESTORE_WINDOW_MS = 24 * 60 * 60 * 1000;

interface Times {
  readonly [id: string]: number;
}

const TimesJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Finite)
);

const decodeTimes = Schema.decodeEffect(TimesJson);

const encodeTimes = Schema.encodeEffect(TimesJson);

const loadTimes = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const saved = yield* store.get(SAVED_TIMES_KEY);

  return yield* Option.match(Option.fromUndefinedOr(saved), {
    onNone: () => Effect.succeed({}),
    onSome: decodeTimes,
  });
}).pipe(Effect.orElseSucceed((): Readonly<Record<string, number>> => ({})));

interface SavedEntry {
  readonly draftKey: string;
  readonly ref: AttachmentRef;
}

const entryKey = ({ draftKey, ref }: SavedEntry): string =>
  `${draftKey} ${ref.id}`;

const entriesOf = (saved: SavedAttachments): ReadonlyArray<SavedEntry> =>
  Record.toEntries(saved).flatMap(([draftKey, refs]) =>
    refs.map((ref) => ({ draftKey, ref }))
  );

const savedOf = (entries: ReadonlyArray<SavedEntry>): SavedAttachments =>
  Array.reduce(
    entries,
    Record.empty<string, ReadonlyArray<AttachmentRef>>(),
    (saved, { draftKey, ref }) => ({
      ...saved,
      [draftKey]: Array.append(saved[draftKey] ?? [], ref),
    })
  );

const savedChanges = (base: SavedAttachments, mine: SavedAttachments) =>
  listChanges(entryKey)(entriesOf(base), entriesOf(mine));

const applySavedChanges = (
  target: SavedAttachments,
  changes: ListChanges<SavedEntry>
): SavedAttachments =>
  savedOf(applyListChanges(entryKey)(entriesOf(target), changes));

const withinRestoreWindow = Effect.fnUntraced(function* (
  saved: SavedAttachments
) {
  const times: Times = yield* loadTimes;
  const now = yield* Clock.currentTimeMillis;

  return Record.map(saved, (refs) =>
    refs.filter(({ id }) =>
      Option.match(Option.fromUndefinedOr(times[id]), {
        onNone: () => true,
        onSome: (at) => now - at < RESTORE_WINDOW_MS,
      })
    )
  );
});

type SavedRaw = Readonly<Record<string, ReadonlyArray<Schema.Json>>>;

const SavedDocument = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(Schema.Json))
);

const decodeSavedDocument = Schema.decodeOption(SavedDocument);

const encodeSavedDocument = Schema.encodeEffect(SavedDocument);

const RefJson = Schema.toCodecJson(AttachmentRef);

const decodeRef = Schema.decodeOption(RefJson);

const encodeRef = Schema.encodeEffect(RefJson);

const RefId = Schema.Struct({ id: Schema.String });

const decodeRefId = Schema.decodeUnknownOption(RefId);

const keyOfJson = (draftKey: string, json: Schema.Json) =>
  Option.match(decodeRef(json), {
    onNone: () =>
      Option.map(decodeRefId(json), ({ id }) => `${draftKey} ${id}`),
    onSome: (ref) => Option.some(entryKey({ draftKey, ref })),
  });

const persistedSaved: Persisted<
  SavedAttachments,
  SavedRaw,
  KeyValueStore.KeyValueStore,
  Schema.SchemaError | KeyValueStore.KeyValueStoreError
> = {
  empty: { value: {}, raw: {}, held: [], unread: [] },
  isEmpty: (raw) => Object.values(raw).every((refs) => refs.length === 0),
  read: (text) =>
    Effect.gen(function* () {
      const document = decodeSavedDocument(text);

      if (Option.isNone(document)) {
        return Option.none();
      }

      const decoded = Record.map(document.value, (refs) =>
        refs.map((json) => ({ json, ref: decodeRef(json) }))
      );

      const value = yield* withinRestoreWindow(
        Record.map(decoded, (refs) =>
          Array.getSomes(refs.map(({ ref }) => ref))
        )
      );

      const isRestored = (draftKey: string, ref: AttachmentRef) =>
        Option.exists(Record.get(value, draftKey), (kept) =>
          kept.some(({ id }) => id === ref.id)
        );

      const raw = Record.map(decoded, (refs, draftKey) =>
        refs
          .filter(({ ref }) =>
            Option.match(ref, {
              onNone: () => true,
              onSome: (read) => isRestored(draftKey, read),
            })
          )
          .map(({ json }) => json)
      );

      const unread = Record.toEntries(decoded).flatMap(([draftKey, refs]) =>
        refs
          .filter(({ ref }) => Option.isNone(ref))
          .map(({ json }) => ({ json, key: keyOfJson(draftKey, json) }))
      );

      return Option.some({
        value,
        raw,
        held: Array.getSomes(unread.map(({ key }) => key)),
        unread: unread.map(({ json, key }) => unreadId(key, json)),
      });
    }),
  write: (raw, merged) =>
    Effect.gen(function* () {
      const kept = Record.map(raw, (refs, draftKey) =>
        refs.filter(
          (json) =>
            !Option.exists(keyOfJson(draftKey, json), (key) =>
              merged.removed.includes(key)
            )
        )
      );

      const present = new Set(
        Record.toEntries(kept).flatMap(([draftKey, refs]) =>
          Array.getSomes(refs.map((json) => keyOfJson(draftKey, json)))
        )
      );

      const added = yield* Effect.forEach(
        entriesOf(merged.value).filter(
          (entry) =>
            merged.set.includes(entryKey(entry)) &&
            !present.has(entryKey(entry))
        ),
        (entry) =>
          Effect.map(encodeRef(entry.ref), (json) => ({
            draftKey: entry.draftKey,
            json,
          }))
      );

      const next = Record.filter(
        Array.reduce(added, kept, (document, { draftKey, json }) => ({
          ...document,
          [draftKey]: Array.append(document[draftKey] ?? [], json),
        })),
        (refs) => refs.length > 0
      );

      const store = yield* KeyValueStore.KeyValueStore;
      const known: Times = yield* loadTimes;
      const now = yield* Clock.currentTimeMillis;

      const ids = Object.values(next).flatMap((refs) =>
        Array.getSomes(
          refs.map((json) => Option.map(decodeRefId(json), ({ id }) => id))
        )
      );

      const times = Record.fromIterableWith(ids, (id) => [
        id,
        known[id] ?? now,
      ]);

      yield* store.set(SAVED_TIMES_KEY, yield* encodeTimes(times));

      return yield* encodeSavedDocument(next);
    }),
};

export const loadSaved: Effect.Effect<
  Stored<SavedAttachments>,
  never,
  KeyValueStore.KeyValueStore
> = loadShared(SAVED_ATTACHMENTS_KEY, persistedSaved);

export const loadSavedFrom = (
  store: KeyValueStore.KeyValueStore
): Effect.Effect<Stored<SavedAttachments>> =>
  Effect.provideService(loadSaved, KeyValueStore.KeyValueStore, store);

export const saveSaved = (
  base: SavedAttachments,
  read: Option.Option<LastRead>,
  saved: SavedAttachments
): Effect.Effect<
  Option.Option<Synced<SavedAttachments>>,
  never,
  KeyValueStore.KeyValueStore
> =>
  Effect.gen(function* () {
    const freshBase = yield* withinRestoreWindow(base);
    const fresh = yield* withinRestoreWindow(saved);

    return yield* mergeStored(
      SAVED_ATTACHMENTS_KEY,
      persistedSaved,
      read,
      (stored, removed, held) =>
        Option.map(
          mergeList(entryKey)(entriesOf(freshBase), entriesOf(fresh))(
            entriesOf(stored),
            removed,
            held
          ),
          (merged) => ({ ...merged, value: savedOf(merged.value) })
        )
    );
  });

export const saveSavedTo = (
  store: KeyValueStore.KeyValueStore,
  base: SavedAttachments,
  read: Option.Option<LastRead>,
  saved: SavedAttachments
): Effect.Effect<Option.Option<Synced<SavedAttachments>>> =>
  Effect.provideService(
    saveSaved(base, read, saved),
    KeyValueStore.KeyValueStore,
    store
  );

export const rebaseSaved = (
  written: SavedAttachments,
  mine: SavedAttachments,
  stored: SavedAttachments
): SavedAttachments => applySavedChanges(stored, savedChanges(written, mine));

const keysOf = (saved: SavedAttachments): ReadonlySet<string> =>
  new Set(entriesOf(saved).map(entryKey));

export const savedWithout = (
  saved: SavedAttachments,
  other: SavedAttachments
): SavedAttachments => {
  const others = keysOf(other);

  return savedOf(
    entriesOf(saved).filter((entry) => !others.has(entryKey(entry)))
  );
};

export const savedWithin = (
  saved: SavedAttachments,
  other: SavedAttachments
): SavedAttachments => savedWithout(saved, savedWithout(saved, other));

export const savedUnion = (
  saved: SavedAttachments,
  other: SavedAttachments
): SavedAttachments =>
  savedOf([...entriesOf(saved), ...entriesOf(savedWithout(other, saved))]);
