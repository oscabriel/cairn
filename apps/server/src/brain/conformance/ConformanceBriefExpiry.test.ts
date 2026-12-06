// The brief expiry scenarios (ADR 0030) on both harnesses, with a short brief lifetime: a pending
// brief expires and its parent is told; a Go after that starts nothing. See `ConformanceSuite.ts`
// for the judge's other parts.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { testLimit } from "../../EventuallyTestKit.ts";
import { DEFAULT_TOOL_OPTIONS } from "../../subagents/SubagentTools.ts";
import {
  allScenarios,
  BRIEF_EXPIRY_SCENARIOS,
  SHORT_BRIEF_TTL_MILLIS,
  SIDES,
  SUITE_OPTIONS,
} from "./ConformanceSuite.ts";
import type { Side } from "./ConformanceSuite.ts";
import { runScenario } from "./HarnessConformance.ts";
import { piDurableTargetWith, scriptedTargetWith } from "./Targets.ts";
import type { MakeTarget } from "./Targets.ts";

describe("brief expiry, with a short brief lifetime", () => {
  const expiryTargets: Readonly<Record<Side, MakeTarget>> = {
    "pi-durable": piDurableTargetWith({
      ...DEFAULT_TOOL_OPTIONS,
      briefTtlMillis: SHORT_BRIEF_TTL_MILLIS,
    }),
    scripted: scriptedTargetWith(SHORT_BRIEF_TTL_MILLIS),
  };

  it.live(
    "every expiry scenario passes on both harnesses",
    () =>
      Effect.gen(function* () {
        const expiry = allScenarios.filter((scenario) =>
          BRIEF_EXPIRY_SCENARIOS.has(scenario.name)
        );

        assert.strictEqual(expiry.length, BRIEF_EXPIRY_SCENARIOS.size);

        const failed: Array<string> = [];

        for (const side of SIDES) {
          for (const scenario of expiry) {
            const outcome = yield* runScenario(
              scenario,
              expiryTargets[side],
              SUITE_OPTIONS
            );

            for (const failure of Option.toArray(outcome.failure)) {
              failed.push(`${side} ${scenario.name}: ${failure}`);
            }
          }
        }

        assert.deepStrictEqual(failed, []);
      }),
    testLimit(120_000)
  );
});
