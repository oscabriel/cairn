import { Context, Effect, Layer, Option } from "effect";
import { KeyValueStore } from "effect/persistence";

import { ClientStorage } from "./ClientStorage.ts";

export const DRAFT_KEY_PREFIX = "cairn:draft:";

export const draftKeyOf = (scope: string): string =>
  `${DRAFT_KEY_PREFIX}${scope}`;

export class DraftStore extends Context.Service<
  DraftStore,
  {
    load(scope: string): Effect.Effect<Option.Option<string>>;
    save(scope: string, text: string): Effect.Effect<void>;
  }
>()("cairn/web/domain/DraftStore") {
  static readonly layerNoDeps = Layer.effect(
    DraftStore,
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      const load = (scope: string) =>
        store.get(draftKeyOf(scope)).pipe(
          Effect.map((text) =>
            Option.filter(Option.fromUndefinedOr(text), (held) => held !== "")
          ),
          Effect.orElseSucceed(() => Option.none<string>())
        );

      const save = (scope: string, text: string) =>
        (text.trim() === ""
          ? store.remove(draftKeyOf(scope))
          : store.set(draftKeyOf(scope), text)
        ).pipe(Effect.orElseSucceed(() => {}));

      return DraftStore.of({ load, save });
    })
  );

  static readonly layer = DraftStore.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = DraftStore.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}
