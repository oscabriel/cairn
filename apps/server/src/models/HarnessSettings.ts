import { Context, Effect, Layer, Option } from "effect";

import type { ModelSource } from "../brain/ModelSource.ts";
import { BASE_HARNESS_SETTINGS } from "../brain/ModelSource.ts";
import type { PiRunSettings } from "./PiConfig.ts";
import { PiConfig } from "./PiConfig.ts";

export type DurableSettings = ReturnType<ModelSource["Service"]["settings"]>;

type CompactionOverride = NonNullable<
  NonNullable<DurableSettings["compaction"]>["modelOverrides"]
>[string];

export const BRIDGE_PROVIDER = "claude-bridge";

export const BRIDGE_COMPACTION: CompactionOverride = {
  backgroundTokens: 0,
  reserveTokens: 16_384,
};

export const harnessSettingsFrom = (
  run: PiRunSettings,
  bridgeModelIds: ReadonlyArray<string>
): DurableSettings => {
  const modelOverrides: Record<string, CompactionOverride> = {};

  for (const [key, override] of run.compaction.modelOverrides) {
    modelOverrides[key] = {
      ...Option.match(override.reserveTokens, {
        onNone: () => ({}),
        onSome: (reserveTokens) => ({ reserveTokens }),
      }),
      ...Option.match(override.keepRecentTokens, {
        onNone: () => ({}),
        onSome: (keepRecentTokens) => ({ keepRecentTokens }),
      }),
    };
  }

  for (const id of bridgeModelIds) {
    const key = `${BRIDGE_PROVIDER}/${id}`;

    modelOverrides[key] = { ...modelOverrides[key], ...BRIDGE_COMPACTION };
  }

  const { providerRetry } = run;

  return {
    ...BASE_HARNESS_SETTINGS,
    stream: {
      transport: run.transport,
      maxRetryDelayMs: providerRetry.maxRetryDelayMs,
      ...Option.match(providerRetry.timeoutMs, {
        onNone: () => ({}),
        onSome: (timeoutMs) => ({ timeoutMs }),
      }),
      ...Option.match(providerRetry.maxRetries, {
        onNone: () => ({}),
        onSome: (maxRetries) => ({ maxRetries }),
      }),
    },
    retry: {
      enabled: run.retry.enabled,
      maxRetries: run.retry.maxRetries,
      baseDelayMs: run.retry.baseDelayMs,
      maxAgentDelayMs: run.retry.maxAgentDelayMs,
    },
    compaction: {
      enabled: run.compaction.enabled,
      reserveTokens: run.compaction.reserveTokens,
      keepRecentTokens: run.compaction.keepRecentTokens,
      modelOverrides,
    },
    steeringMode: run.steeringMode,
    followUpMode: run.followUpMode,
    afterFailedRun: "keep",
  };
};

export class HarnessSettings extends Context.Service<
  HarnessSettings,
  {
    settings(bridgeModelIds: ReadonlyArray<string>): DurableSettings;
  }
>()("cairn/server/models/HarnessSettings") {
  static readonly layerNoDeps = Layer.effect(
    HarnessSettings,
    Effect.gen(function* () {
      const pi = yield* PiConfig;

      return HarnessSettings.of({
        settings: (bridgeModelIds) =>
          harnessSettingsFrom(pi.current().run, bridgeModelIds),
      });
    })
  );

  static readonly layer = HarnessSettings.layerNoDeps.pipe(
    Layer.provide(PiConfig.layer)
  );
}
