import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert } from "@effect/vitest";
import { Duration, Effect, Option, Result } from "effect";

import { slackened, TEST_SLACK } from "../../EventuallyTestKit.ts";
import {
  registerHarnessConformance,
  runScenario,
} from "./HarnessConformance.ts";
import type { ConformanceRunner, RunOptions } from "./HarnessConformance.ts";
import type { Mutation } from "./Mutations.ts";
import { piDurableTarget, scriptedTarget } from "./Targets.ts";
import type { MakeTarget } from "./Targets.ts";
import { parseTranscript } from "./Transcript.ts";
import type { Scenario } from "./Transcript.ts";

export const CONFORMANCE_DIR = import.meta.dirname;

export const allScenarios: ReadonlyArray<Scenario> = readdirSync(
  path.join(CONFORMANCE_DIR, "scenarios")
)
  .filter((name) => name.endsWith(".ndjson"))
  .toSorted()
  .map((name) =>
    Result.getOrThrow(
      parseTranscript(
        readFileSync(path.join(CONFORMANCE_DIR, "scenarios", name), "utf-8")
      )
    )
  );

export const BRIEF_EXPIRY_SCENARIOS: ReadonlySet<string> = new Set([
  "subagent_brief_expired",
  "subagent_brief_expired_across_restart",
]);

export const SHORT_BRIEF_TTL_MILLIS = 1000;

export const scenarios = allScenarios.filter(
  (scenario) => !BRIEF_EXPIRY_SCENARIOS.has(scenario.name)
);

export const isSubagentScenario = (scenario: Scenario) =>
  scenario.name.startsWith("subagent_");

export type Side = "pi-durable" | "scripted";

export const PENDING: Readonly<Record<Side, ReadonlySet<string>>> = {
  "pi-durable": new Set(),
  scripted: new Set(),
};

export const TARGETS: Readonly<Record<Side, MakeTarget>> = {
  "pi-durable": piDurableTarget,
  scripted: scriptedTarget,
};

export const SIDES: ReadonlyArray<Side> = ["pi-durable", "scripted"];

export const passingOn = (side: Side) =>
  scenarios.filter((scenario) => !PENDING[side].has(scenario.name));

const pendingOn = (side: Side) =>
  scenarios.filter((scenario) => PENDING[side].has(scenario.name));

export const SUITE_OPTIONS: RunOptions = {
  timeout: slackened(Duration.seconds(5)),
  mutations: new Set<Mutation>(),
  awaitAtRest: false,
};

type LiveTest = (
  name: string,
  self: () => Effect.Effect<void>,
  timeout: number
) => void;

export interface Runner extends ConformanceRunner {
  readonly it: ConformanceRunner["it"] & {
    readonly live: LiveTest & {
      readonly skipIf: (condition: boolean) => LiveTest;
    };
  };
}

export const registerSide = (
  runner: Runner,
  side: Side,
  part: number,
  parts: number
) => {
  registerHarnessConformance(
    runner,
    `${side} harness`,
    TARGETS[side],
    passingOn(side).filter((_, index) => index % parts === part),
    SUITE_OPTIONS
  );

  if (part !== 0) {
    return;
  }

  runner.describe(`${side} harness, pending scenarios`, () => {
    runner.it.live.skipIf(pendingOn(side).length === 0)(
      "every pending scenario still fails",
      () =>
        Effect.gen(function* () {
          const outcomes = yield* Effect.forEach(
            pendingOn(side),
            (scenario) => runScenario(scenario, TARGETS[side], SUITE_OPTIONS),
            { concurrency: 6 }
          );

          const passed = outcomes.flatMap((outcome) =>
            Option.isNone(outcome.failure) ? [outcome.scenario] : []
          );

          console.log(
            JSON.stringify({
              side,
              pending: outcomes.length,
              failing: outcomes.length - passed.length,
            })
          );

          assert.deepStrictEqual(
            passed,
            [],
            `these scenarios now pass on the ${side} harness: remove them from PENDING`
          );
        }),
      300_000 * TEST_SLACK
    );
  });
};
