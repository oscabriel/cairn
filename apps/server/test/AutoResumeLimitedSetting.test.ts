import { BrainId } from "@cairn/domain/Ids";
import { AutoResumeLimitedRuns } from "@cairn/domain/policies/ResumeLimitedRuns";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";

import {
  BrainConfig,
  brainConfigInputFromEnv,
  EMPTY_PATCH,
  resolveBrainConfig,
} from "../src/config/BrainConfig.ts";
import { autoResumeLimitedSetting } from "../src/model/DomainAccess.ts";

const settingFrom = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const input = yield* brainConfigInputFromEnv;
    const config = yield* resolveBrainConfig(
      "/data/cairn",
      { brainId: BrainId.make("brain-limit-resume-setting"), ...EMPTY_PATCH },
      "test",
      input.patch
    );

    return yield* Effect.service(AutoResumeLimitedRuns).pipe(
      Effect.provide(
        autoResumeLimitedSetting.pipe(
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

describe("the setting that resumes usage-limited runs", () => {
  it.effect(
    "arms limited runs by itself with CAIRN_AUTO_RESUME_LIMITED=true, leaves it off otherwise, and refuses a value that is not a boolean",
    () =>
      Effect.gen(function* () {
        expect([
          yield* settingFrom({ CAIRN_AUTO_RESUME_LIMITED: "true" }),
          yield* settingFrom({ CAIRN_AUTO_RESUME_LIMITED: "false" }),
          yield* settingFrom({}),
          yield* settingFrom({ CAIRN_AUTO_RESUME_LIMITED: "sometimes" }),
        ]).toStrictEqual([true, false, false, "invalid_value"]);
      })
  );
});
