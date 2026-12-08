import { MemoryStorage } from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Context, Effect, Layer } from "effect";

import { durable } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";

export class PiStorage extends Context.Service<
  PiStorage,
  {
    readonly open: Effect.Effect<Storage, PiDurableError>;
  }
>()("cairn/harness/pi/PiStorage") {
  static readonly layerMemory = Layer.sync(PiStorage, () =>
    PiStorage.of({ open: Effect.sync(() => new MemoryStorage()) })
  );

  static readonly layerOf = (storage: Storage) =>
    Layer.succeed(PiStorage, PiStorage.of({ open: Effect.succeed(storage) }));

  static readonly layerSqlite = (file: string) =>
    Layer.succeed(
      PiStorage,
      PiStorage.of({
        open: durable(
          "open-sqlite",
          async () => await openNodeSqliteStorage(file)
        ),
      })
    );
}
