import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";

const STORAGE_PROBE_KEY = "cairn:storage-probe";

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
