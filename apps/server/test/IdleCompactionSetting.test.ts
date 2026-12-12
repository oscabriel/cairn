import { BrainId } from "@cairn/domain/Ids";
import { IdleCompactionEnabled } from "@cairn/domain/policies/IdleCompaction";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";

import {
  BrainConfig,
  brainConfigInputFromEnv,
  EMPTY_PATCH,
  resolveBrainConfig,
} from "../src/config/BrainConfig.ts";
import { idleCompactionSetting } from "../src/model/DomainAccess.ts";

const settingFrom = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const input = yield* brainConfigInputFromEnv;
    const config = yield* resolveBrainConfig(
      "/data/cairn",
      { brainId: BrainId.make("brain-idle-setting"), ...EMPTY_PATCH },
      "test",
      input.patch
    );

    return yield* Effect.service(IdleCompactionEnabled).pipe(
      Effect.provide(
        idleCompactionSetting.pipe(
          Layer.provide(Layer.succeed(BrainConfig, BrainConfig.of(config)))
        )
      )
    );
  }).pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
    Effect.match({
      onFailure: (error) => error.reason,
      onSuccess: (enabled) => enabled,
    })
  );

describe("the idle compaction setting", () => {
  it.effect(
    "turns the policy on with CAIRN_IDLE_COMPACTION=true, leaves it off otherwise, and refuses a value that is not a boolean",
    () =>
      Effect.gen(function* () {
        expect([
          yield* settingFrom({ CAIRN_IDLE_COMPACTION: "true" }),
          yield* settingFrom({ CAIRN_IDLE_COMPACTION: "false" }),
          yield* settingFrom({}),
          yield* settingFrom({ CAIRN_IDLE_COMPACTION: "sometimes" }),
        ]).toStrictEqual([true, false, false, "invalid_value"]);
      })
  );
});
