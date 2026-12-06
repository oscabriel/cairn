import type { ProviderUsage, UsageSnapshot } from "@cairn/protocol/Usage";
import { Context, Effect, Layer, Option, Stream } from "effect";

import { BridgeProvider } from "../models/BridgeProvider.ts";
import { CodexAccess } from "../models/CodexAccess.ts";
import { PiModelSource } from "../models/PiModelSource.ts";
import { CodexSignals } from "./CodexSignals.ts";
import { CodexUsage } from "./CodexUsage.ts";

const NOTHING: Stream.Stream<ReadonlyArray<ProviderUsage>> = Stream.concat(
  Stream.succeed([]),
  Stream.never
);

export const OPENCODE_GO_PROVIDER = "opencode-go";

const OPENCODE_GO_ROW: ProviderUsage = {
  provider: OPENCODE_GO_PROVIDER,
  reading: "unsupported",
  windows: [],
  checkedAt: Option.none(),
};

export class UsageFeed extends Context.Service<
  UsageFeed,
  {
    readonly snapshots: Stream.Stream<UsageSnapshot>;
  }
>()("cairn/server/usage/UsageFeed") {
  static readonly layerNoDeps = Layer.effect(
    UsageFeed,
    Effect.gen(function* () {
      const bridge = yield* BridgeProvider;
      const codex = yield* CodexUsage;
      const models = yield* PiModelSource;

      const claudeRows = Option.match(bridge.usage, {
        onNone: () => NOTHING,
        onSome: (usage) => usage.watch,
      });

      const openCodeRows = Stream.concat(
        Stream.fromEffect(
          models.providers.pipe(
            Effect.map((statuses) =>
              statuses.some(
                (status) =>
                  status.provider === OPENCODE_GO_PROVIDER &&
                  status.state === "ready"
              )
                ? [OPENCODE_GO_ROW]
                : []
            ),
            Effect.orElseSucceed((): ReadonlyArray<ProviderUsage> => [])
          )
        ),
        Stream.never
      );

      const snapshots = Stream.zipLatestAll(
        claudeRows,
        codex.watch,
        openCodeRows
      ).pipe(
        Stream.map(([claude, codexRows, openCode]): UsageSnapshot => ({
          providers: [...claude, ...codexRows, ...openCode],
        }))
      );

      return UsageFeed.of({ snapshots });
    })
  );

  static readonly layer = Layer.merge(UsageFeed.layerNoDeps, CodexSignals).pipe(
    Layer.provide(
      CodexUsage.layer.pipe(Layer.provideMerge(CodexAccess.layerIfHeld))
    )
  );
}
