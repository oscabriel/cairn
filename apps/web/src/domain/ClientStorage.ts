import { BrowserKeyValueStore, IndexedDb } from "@effect/platform-browser";
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";

const STORAGE_PROBE_KEY = "cairn:storage-probe";

export const DEVICE_CACHE_DATABASE = "cairn:device-cache";

const localStorageWorks = Effect.try({
  try: () => {
    globalThis.localStorage.setItem(STORAGE_PROBE_KEY, STORAGE_PROBE_KEY);
    globalThis.localStorage.removeItem(STORAGE_PROBE_KEY);
  },
  catch: () => false,
}).pipe(
  Effect.as(true),
  Effect.orElseSucceed(() => false)
);

export const ClientStorage = Layer.unwrap(
  Effect.map(localStorageWorks, (works) =>
    works ? BrowserKeyValueStore.layerLocalStorage : KeyValueStore.layerMemory
  )
);

const indexedDbWorks = Effect.sync(
  () => "indexedDB" in globalThis && "IDBKeyRange" in globalThis
);

export const DeviceCacheStorage = Layer.unwrap(
  Effect.map(indexedDbWorks, (works) =>
    works
      ? BrowserKeyValueStore.layerIndexedDb({
          database: DEVICE_CACHE_DATABASE,
        }).pipe(
          Layer.provide(IndexedDb.layerWindow),
          Layer.catchTag("KeyValueStoreError", () => KeyValueStore.layerMemory)
        )
      : KeyValueStore.layerMemory
  )
);
