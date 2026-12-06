import type { Equivalence, Stream } from "effect";
import { Array, Clock, Effect, Option, Random, Record, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import { streamFromEventFilterMap } from "../dom/Events.ts";

export interface RecordChanges<A> {
  readonly set: Readonly<Record<string, A>>;
  readonly removed: ReadonlyArray<string>;
}

export const recordChanges =
  <A>(equivalence: Equivalence.Equivalence<A>) =>
  (
    base: Readonly<Record<string, A>>,
    mine: Readonly<Record<string, A>>
  ): RecordChanges<A> => ({
    set: Record.filter(mine, (value, key) =>
      Option.match(Record.get(base, key), {
        onNone: () => true,
        onSome: (was) => !equivalence(was, value),
      })
    ),
    removed: Array.filter(Record.keys(base), (key) => !Record.has(mine, key)),
  });

export const isEmptyRecordChanges = <A>(changes: RecordChanges<A>): boolean =>
  Record.isEmptyRecord(changes.set) && changes.removed.length === 0;

export const applyRecordChanges = <A>(
  target: Readonly<Record<string, A>>,
  changes: RecordChanges<A>
): Record<string, A> => ({
  ...Record.filter(target, (_value, key) => !changes.removed.includes(key)),
  ...changes.set,
});

export interface ListChanges<A> {
  readonly added: ReadonlyArray<A>;
  readonly removed: ReadonlyArray<string>;
}

export const listChanges =
  <A>(keyOf: (item: A) => string) =>
  (base: ReadonlyArray<A>, mine: ReadonlyArray<A>): ListChanges<A> => {
    const baseKeys = new Set(base.map(keyOf));
    const mineKeys = new Set(mine.map(keyOf));

    return {
      added: Array.filter(mine, (item) => !baseKeys.has(keyOf(item))),
      removed: Array.filter([...baseKeys], (key) => !mineKeys.has(key)),
    };
  };

export const isEmptyListChanges = <A>(changes: ListChanges<A>): boolean =>
  changes.added.length === 0 && changes.removed.length === 0;

export const applyListChanges =
  <A>(keyOf: (item: A) => string) =>
  (target: ReadonlyArray<A>, changes: ListChanges<A>): ReadonlyArray<A> => {
    const removed = new Set(changes.removed);
    const kept = Array.filter(target, (item) => !removed.has(keyOf(item)));
    const present = new Set(kept.map(keyOf));

    return [
      ...kept,
      ...Array.filter(changes.added, (item) => !present.has(keyOf(item))),
    ];
  };

export type Removals = Readonly<Record<string, number>>;

export const REMOVAL_MEMORY_MS = 24 * 60 * 60 * 1000;

export const removalsKey = (key: string): string => `${key}:removed`;

export const recoveryKey = (key: string): string => `${key}:recovery`;

export const generationKey = (key: string): string => `${key}:generation`;

export const LastRead = Schema.Struct({
  generation: Schema.String,
  at: Schema.Finite,
});

export type LastRead = typeof LastRead.Type;

export const laterRead = (
  read: Option.Option<LastRead>,
  other: Option.Option<LastRead>
): Option.Option<LastRead> =>
  Option.exists(other, (last) =>
    Option.match(read, {
      onNone: () => true,
      onSome: (answer) => last.at > answer.at,
    })
  )
    ? other
    : read;

export const clearedSince = (
  last: Option.Option<LastRead>,
  read: Option.Option<LastRead>
): boolean =>
  Option.isSome(last) &&
  laterRead(read, last) === read &&
  Option.exists(read, (answer) => answer.generation !== last.value.generation);

export type Removed = (key: string) => boolean;

const currentGeneration = (key: string) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const held = yield* store.get(generationKey(key));

    if (held !== undefined) {
      return held;
    }

    const now = yield* Clock.currentTimeMillis;
    const random = yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER);
    const minted = `${now.toString(36)}-${random.toString(36)}`;

    yield* store.set(generationKey(key), minted);

    return minted;
  });

const readNow = (key: string) =>
  Effect.gen(function* () {
    const generation = yield* currentGeneration(key);
    const at = yield* Clock.currentTimeMillis;

    return { generation, at } satisfies LastRead;
  });

const RemovalsJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Finite)
);

const decodeRemovals = Schema.decodeEffect(RemovalsJson);

const encodeRemovals = Schema.encodeEffect(RemovalsJson);

const loadRemovals = (key: string) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const saved = yield* store.get(removalsKey(key));
    const now = yield* Clock.currentTimeMillis;

    const removals: Removals = yield* Option.match(
      Option.fromUndefinedOr(saved),
      {
        onNone: () => Effect.succeed({}),
        onSome: decodeRemovals,
      }
    );

    return Record.filter(removals, (at) => now - at < REMOVAL_MEMORY_MS);
  }).pipe(Effect.orElseSucceed((): Removals => ({})));

export interface Merged<A> {
  readonly value: A;
  readonly set: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<string>;
}

export const mergeRecord =
  <A>(equivalence: Equivalence.Equivalence<A>) =>
  (base: Readonly<Record<string, A>>, mine: Readonly<Record<string, A>>) =>
  (
    stored: Readonly<Record<string, A>>,
    removed: Removed,
    held: ReadonlyArray<string>
  ): Option.Option<Merged<Record<string, A>>> => {
    const changes = recordChanges(equivalence)(base, mine);

    const lost = Record.filter(
      mine,
      (_value, key) =>
        !Record.has(stored, key) && !held.includes(key) && !removed(key)
    );

    const set = { ...lost, ...changes.set };

    return isEmptyRecordChanges({ set, removed: changes.removed })
      ? Option.none()
      : Option.some({
          value: applyRecordChanges(stored, { set, removed: changes.removed }),
          set: Record.keys(set),
          removed: changes.removed,
        });
  };

export const mergeList =
  <A>(keyOf: (item: A) => string) =>
  (base: ReadonlyArray<A>, mine: ReadonlyArray<A>) =>
  (
    stored: ReadonlyArray<A>,
    removed: Removed,
    held: ReadonlyArray<string>
  ): Option.Option<Merged<ReadonlyArray<A>>> => {
    const changes = listChanges(keyOf)(base, mine);
    const storedKeys = new Set([...stored.map(keyOf), ...held]);
    const addedKeys = new Set(changes.added.map(keyOf));

    const lost = Array.filter(mine, (item) => {
      const key = keyOf(item);

      return !storedKeys.has(key) && !addedKeys.has(key) && !removed(key);
    });

    const added = [...lost, ...changes.added];

    return isEmptyListChanges({ added, removed: changes.removed })
      ? Option.none()
      : Option.some({
          value: applyListChanges(keyOf)(stored, {
            added,
            removed: changes.removed,
          }),
          set: added.map(keyOf),
          removed: changes.removed,
        });
  };

export interface Readable<A, Raw> {
  readonly value: A;
  readonly raw: Raw;
  readonly held: ReadonlyArray<string>;
  readonly unread: ReadonlyArray<string>;
}

export const unreadId = (
  key: Option.Option<string>,
  json: Schema.Json
): string => Option.getOrElse(key, () => `#${JSON.stringify(json)}`);

export interface Persisted<A, Raw, R, E> {
  readonly empty: Readable<A, Raw>;
  readonly isEmpty: (raw: Raw) => boolean;
  readonly read: (
    text: string
  ) => Effect.Effect<Option.Option<Readable<A, Raw>>, never, R>;
  readonly write: (raw: Raw, merged: Merged<A>) => Effect.Effect<string, E, R>;
}

interface Found<A, Raw> {
  readonly at: string;
  readonly readable: Readable<A, Raw>;
}

const findStored = Effect.fnUntraced(function* <A, Raw, R, E>(
  key: string,
  persisted: Persisted<A, Raw, R, E>
) {
  const store = yield* KeyValueStore.KeyValueStore;

  const readAt = (at: string) =>
    Effect.flatMap(store.get(at), (text) =>
      Option.match(Option.fromUndefinedOr(text), {
        onNone: () => Effect.succeedSome(persisted.empty),
        onSome: persisted.read,
      })
    );

  const atKey = yield* readAt(key);

  if (Option.isSome(atKey)) {
    return Option.some<Found<A, Raw>>({ at: key, readable: atKey.value });
  }

  const atRecovery = yield* readAt(recoveryKey(key));

  return Option.map(atRecovery, (readable): Found<A, Raw> => ({
    at: recoveryKey(key),
    readable,
  }));
});

const UNREADABLE_VALUE = "*unreadable";

const LEFT_RECOVERY = "*recovery";

export interface Stored<A> {
  readonly value: A;
  readonly unread: ReadonlyArray<string>;
  readonly read: Option.Option<LastRead>;
}

const recoveryLeft = Effect.fnUntraced(function* <A, Raw, R, E>(
  key: string,
  persisted: Persisted<A, Raw, R, E>
) {
  const store = yield* KeyValueStore.KeyValueStore;
  const text = yield* store.get(recoveryKey(key));

  return yield* Option.match(Option.fromUndefinedOr(text), {
    onNone: () => Effect.succeed(false),
    onSome: (copy) =>
      Effect.map(
        persisted.read(copy),
        (readable) =>
          !Option.exists(readable, ({ raw }) => persisted.isEmpty(raw))
      ),
  });
});

export const loadShared = <A, Raw, R, E>(
  key: string,
  persisted: Persisted<A, Raw, R, E>
): Effect.Effect<Stored<A>, never, R | KeyValueStore.KeyValueStore> =>
  Effect.gen(function* () {
    const read = yield* Effect.option(readNow(key));
    const found = yield* findStored(key, persisted);

    if (Option.isNone(found)) {
      return {
        value: persisted.empty.value,
        unread: [UNREADABLE_VALUE],
        read,
      };
    }

    const { at, readable } = found.value;

    if (at !== key) {
      return {
        value: readable.value,
        unread: [UNREADABLE_VALUE, ...readable.unread],
        read,
      };
    }

    const left = yield* recoveryLeft(key, persisted);

    return {
      value: readable.value,
      unread: left ? [...readable.unread, LEFT_RECOVERY] : readable.unread,
      read,
    };
  }).pipe(
    Effect.orElseSucceed((): Stored<A> => ({
      value: persisted.empty.value,
      unread: [],
      read: Option.none(),
    }))
  );

const toldKey = (key: string): string => `${key}:told`;

const ToldJson = Schema.fromJsonString(Schema.Array(Schema.String));

const decodeTold = Schema.decodeEffect(ToldJson);

const encodeTold = Schema.encodeEffect(ToldJson);

const tellOnce = (key: string, unread: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const saved = yield* store.get(toldKey(key));

    const told: ReadonlyArray<string> = yield* Option.match(
      Option.fromUndefinedOr(saved),
      {
        onNone: () => Effect.succeed([]),
        onSome: (text) =>
          decodeTold(text).pipe(
            Effect.orElseSucceed((): ReadonlyArray<string> => [])
          ),
      }
    );

    const ids = Array.dedupe(unread);
    const tell = ids.some((id) => !told.includes(id));

    if (tell || told.length !== ids.length) {
      yield* ids.length === 0
        ? store.remove(toldKey(key))
        : store.set(toldKey(key), yield* encodeTold(ids));
    }

    return tell;
  }).pipe(Effect.orElseSucceed(() => unread.length > 0));

export interface Loaded<A> {
  readonly value: A;
  readonly tell: boolean;
  readonly read: Option.Option<LastRead>;
}

export const readShared = <A, Raw, R, E>(
  key: string,
  persisted: Persisted<A, Raw, R, E>
): Effect.Effect<Loaded<A>, never, R | KeyValueStore.KeyValueStore> =>
  Effect.flatMap(loadShared(key, persisted), ({ read, unread, value }) =>
    Effect.map(tellOnce(key, unread), (tell) => ({ value, tell, read }))
  );

export interface Synced<A> {
  readonly value: A;
  readonly read: LastRead;
}

export const mergeStored = <A, Raw, R, E>(
  key: string,
  persisted: Persisted<A, Raw, R, E>,
  read: Option.Option<LastRead>,
  merge: (
    stored: A,
    removed: Removed,
    held: ReadonlyArray<string>
  ) => Option.Option<Merged<A>>
): Effect.Effect<
  Option.Option<Synced<A>>,
  never,
  R | KeyValueStore.KeyValueStore
> =>
  Effect.gen(function* () {
    const now = yield* readNow(key);
    const found = yield* findStored(key, persisted);

    if (Option.isNone(found)) {
      return Option.none<Synced<A>>();
    }

    const { at, readable } = found.value;
    const removals = yield* loadRemovals(at);

    const complete = Option.exists(
      read,
      (last) =>
        last.generation === now.generation &&
        now.at - last.at < REMOVAL_MEMORY_MS
    );

    const merged = merge(
      readable.value,
      complete ? (entry) => Record.has(removals, entry) : () => true,
      readable.held
    );

    if (Option.isNone(merged)) {
      return Option.some({ value: readable.value, read: now });
    }

    const store = yield* KeyValueStore.KeyValueStore;
    const text = yield* persisted.write(readable.raw, merged.value);

    const next: Record<string, number> = {
      ...Record.filter(
        removals,
        (_at, removedKey) => !merged.value.set.includes(removedKey)
      ),
      ...Record.fromIterableWith(merged.value.removed, (removedKey) => [
        removedKey,
        now.at,
      ]),
    };

    yield* store.set(removalsKey(at), yield* encodeRemovals(next));
    yield* store.set(at, text);

    return Option.some({ value: merged.value.value, read: now });
  }).pipe(Effect.orElseSucceed(() => Option.none<Synced<A>>()));

const RecordDocument = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json)
);

const decodeRecordDocument = Schema.decodeOption(RecordDocument);

const encodeRecordDocument = Schema.encodeEffect(RecordDocument);

export const persistedRecord = <A>(
  entry: Schema.Codec<A, Schema.Json>
): Persisted<
  Record<string, A>,
  Readonly<Record<string, Schema.Json>>,
  never,
  Schema.SchemaError
> => {
  const decodeEntry = Schema.decodeOption(entry);
  const encodeEntry = Schema.encodeEffect(entry);

  return {
    empty: { value: {}, raw: {}, held: [], unread: [] },
    isEmpty: Record.isEmptyRecord,
    read: (text) =>
      Effect.succeed(
        Option.map(decodeRecordDocument(text), (raw) => {
          const decoded = Record.map(raw, (json) => decodeEntry(json));
          const held = Record.keys(Record.filter(decoded, Option.isNone));

          return {
            value: Record.getSomes(decoded),
            raw,
            held,
            unread: held,
          };
        })
      ),
    write: (raw, merged) =>
      Effect.gen(function* () {
        const set = yield* Effect.forEach(
          Record.toEntries(
            Record.filter(merged.value, (_value, key) =>
              merged.set.includes(key)
            )
          ),
          ([key, value]) =>
            Effect.map(encodeEntry(value), (json) => [key, json] as const)
        );

        return yield* encodeRecordDocument({
          ...Record.filter(raw, (_json, key) => !merged.removed.includes(key)),
          ...Record.fromEntries(set),
        });
      }),
  };
};

const ListDocument = Schema.fromJsonString(Schema.Array(Schema.Json));

const decodeListDocument = Schema.decodeOption(ListDocument);

const encodeListDocument = Schema.encodeEffect(ListDocument);

export const persistedList = <A>(
  item: Schema.Codec<A, Schema.Json>,
  keyOf: (item: A) => string,
  unreadKey: (json: Schema.Json) => Option.Option<string>
): Persisted<
  ReadonlyArray<A>,
  ReadonlyArray<Schema.Json>,
  never,
  Schema.SchemaError
> => {
  const decodeItem = Schema.decodeOption(item);
  const encodeItem = Schema.encodeEffect(item);

  const keyOfJson = (json: Schema.Json): Option.Option<string> =>
    Option.match(decodeItem(json), {
      onNone: () => unreadKey(json),
      onSome: (decoded) => Option.some(keyOf(decoded)),
    });

  return {
    empty: { value: [], raw: [], held: [], unread: [] },
    isEmpty: (raw) => raw.length === 0,
    read: (text) =>
      Effect.succeed(
        Option.map(decodeListDocument(text), (raw) => {
          const unread = raw.filter((json) => Option.isNone(decodeItem(json)));

          return {
            value: Array.getSomes(raw.map((json) => decodeItem(json))),
            raw,
            held: Array.getSomes(unread.map(unreadKey)),
            unread: unread.map((json) => unreadId(unreadKey(json), json)),
          };
        })
      ),
    write: (raw, merged) =>
      Effect.gen(function* () {
        const kept = raw.filter(
          (json) =>
            !Option.exists(keyOfJson(json), (key) =>
              merged.removed.includes(key)
            )
        );

        const present = new Set(Array.getSomes(kept.map(keyOfJson)));

        const added = yield* Effect.forEach(
          merged.value.filter(
            (value) =>
              merged.set.includes(keyOf(value)) && !present.has(keyOf(value))
          ),
          (value) => encodeItem(value)
        );

        return yield* encodeListDocument([...kept, ...added]);
      }),
  };
};

export const storageChanges = <A>(key: string, message: A): Stream.Stream<A> =>
  streamFromEventFilterMap({
    target: window,
    type: "storage",
    filterMapEvent: (event) =>
      event.key === key || event.key === recoveryKey(key) || event.key === null
        ? Option.some(message)
        : Option.none(),
  });
