import { Effect, Layer, Stream } from "effect";

import { Claude } from "./Claude.ts";
import { ClaudeSdk } from "./ClaudeSdk.ts";
import { ClaudeSlots } from "./ClaudeSlots.ts";
import { ClaudeSummary } from "./ClaudeSummary.ts";
import { ClaudeUsage } from "./ClaudeUsage.ts";

const usageFeed = Layer.effectDiscard(
  Effect.gen(function* () {
    const claude = yield* Claude;
    const usage = yield* ClaudeUsage;

    yield* Effect.forkScoped(
      Stream.runForEach(claude.rateLimits, (info) => usage.observe(info))
    );
  })
);

export const bridgeLayerNoDeps = usageFeed.pipe(
  Layer.provideMerge(Claude.layerNoDeps),
  Layer.provideMerge(
    Layer.mergeAll(ClaudeUsage.layerNoDeps, ClaudeSummary.layerNoDeps)
  ),
  Layer.provideMerge(ClaudeSlots.layer)
);

export const bridgeLayer = bridgeLayerNoDeps.pipe(
  Layer.provideMerge(ClaudeSdk.layer)
);
