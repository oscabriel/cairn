import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { testLimit } from "../../EventuallyTestKit.ts";
import { DEFAULT_TOOL_OPTIONS } from "../../subagents/SubagentTools.ts";
import { registerSide, scenarios, SUITE_OPTIONS } from "./ConformanceSuite.ts";
import { runScenario } from "./HarnessConformance.ts";
import { piDurableTargetWith } from "./Targets.ts";

registerSide({ describe, it }, "pi-durable", 0, 4);

const SHARED_RUN_SCENARIOS: ReadonlySet<string> = new Set([
  "subagent_kept_steer_shares_next_failed_run",
  "subagent_send_and_user_message_fail_alike_in_two_runs",
  "subagent_send_and_user_steer_share_a_run",
  "subagent_send_steer_shares_a_stopped_run",
  "subagent_typed_brief_run_shares_user_steer",
  "subagent_typed_nudge_run_shares_user_steer",
  "subagent_typed_result_after_stopped_run",
  "subagent_typed_result_late_reporter",
  "subagent_typed_steer_then_result_stopped",
  "subagent_user_message_and_send_fail_alike_in_two_runs",
  "subagent_user_steer_and_send_share_a_failed_run",
  "subagent_user_steer_and_send_share_a_run",
  "subagent_user_steer_shares_a_stopped_run",
]);

const HELD_SETTLE_DELAY_MILLIS = 300;

describe.each([
  { first: "quiet", heldQuiet: false },
  { first: "waking", heldQuiet: true },
])(
  "pi-durable harness, a shared run settled by its $first input first",
  ({ heldQuiet }) => {
    it.live(
      "every shared-run scenario passes",
      () =>
        Effect.gen(function* () {
          const target = piDurableTargetWith({
            ...DEFAULT_TOOL_OPTIONS,
            settleDelayMillis: (quiet) =>
              quiet === heldQuiet ? HELD_SETTLE_DELAY_MILLIS : 0,
          });

          const outcomes = yield* Effect.forEach(
            scenarios.filter((scenario) =>
              SHARED_RUN_SCENARIOS.has(scenario.name)
            ),
            (scenario) => runScenario(scenario, target, SUITE_OPTIONS),
            { concurrency: 4 }
          );

          assert.strictEqual(outcomes.length, SHARED_RUN_SCENARIOS.size);
          assert.deepStrictEqual(
            outcomes.flatMap((outcome) =>
              Option.match(outcome.failure, {
                onNone: () => [],
                onSome: (failure) => [`${outcome.scenario}: ${failure}`],
              })
            ),
            []
          );
        }),
      testLimit(120_000)
    );
  }
);
