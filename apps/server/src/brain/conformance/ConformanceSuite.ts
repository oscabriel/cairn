// The harness seam's outside judge (ADR 0024), shared by the files that run it: every scenario's
// hand-written expectations against both harnesses. The judge is split over several test files
// only so Vitest runs its parts on separate workers: most of its time is spent waiting out
// timeouts, not computing. The parts are:
//
// - `ConformancePiDurable*.test.ts` and `ConformanceScripted*.test.ts`: the suite on one side,
//   dealt over several files, with that side's pending scenarios and (pi-durable only) the shared
//   runs settled in each order in the first.
// - `ConformanceBriefExpiry.test.ts`: the brief expiry scenarios.
//
// The drift goldens and the mutation check were removed on 2026-12-06 (the user: they cost most
// of the test run and held changes back). `Mutations.ts` and the `mutations` and `awaitAtRest`
// run options are what is left of them, unused.
//
// Scenarios are written before the code that passes them. A scenario listed as pending on a side
// must still fail there; the package that makes it pass removes it from the list, so a pending
// scenario that starts passing fails its side's file until it is promoted.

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

/** The folder holding `scenarios/`. */
export const CONFORMANCE_DIR = import.meta.dirname;

/** Every scenario in `scenarios/`, by name. */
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

/**
 * Scenarios that wait for a brief to expire. They run on both harnesses with briefs that live
 * `SHORT_BRIEF_TTL_MILLIS` (below), not a week, so they are kept out of the suite's other runs.
 */
export const BRIEF_EXPIRY_SCENARIOS: ReadonlySet<string> = new Set([
  "subagent_brief_expired",
  "subagent_brief_expired_across_restart",
]);

/** A brief's lifetime in the expiry scenarios: long enough to look at it, short enough to wait. */
export const SHORT_BRIEF_TTL_MILLIS = 1000;

/** The scenarios of the suite. */
export const scenarios = allScenarios.filter(
  (scenario) => !BRIEF_EXPIRY_SCENARIOS.has(scenario.name)
);

/** The subagent scenario groups (ADR 0028), which the subagent mutations are judged on. */
export const isSubagentScenario = (scenario: Scenario) =>
  scenario.name.startsWith("subagent_");

export type Side = "pi-durable" | "scripted";

/**
 * Scenarios each side does not pass yet: none. pi-durable passes the subagent groups with the
 * subagents extension (`subagents/`), and the scripted harness models them.
 *
 * Some windows of the subagents note's groups are outside this suite.
 * `subagent_result_once_with_crash` crashes while the child's answer and the parent's woken run
 * are held; the scripted reporter settles and reports in single critical sections a crash line
 * cannot split, so the windows between the child's answer, the settlement and the report are not
 * run here. `subagent_brief_declined` covers declined and revised briefs; an expired brief (group
 * 2's third case) is `subagent_brief_expired`, run with a short brief lifetime in
 * `ConformanceBriefExpiry.test.ts`. The kills around Go itself (inside the answering commit,
 * mid-start, five in a row) are not run here either.
 */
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

/**
 * The suite's run options: no mutation, and a timeout long enough that only a fault trips it (five
 * seconds on a quiet machine, scaled by the test slack).
 */
export const SUITE_OPTIONS: RunOptions = {
  timeout: slackened(Duration.seconds(5)),
  mutations: new Set<Mutation>(),
  awaitAtRest: false,
};

/** The `it.live` of `@effect/vitest`: a test that runs an Effect on the live clock. */
type LiveTest = (
  name: string,
  self: () => Effect.Effect<void>,
  timeout: number
) => void;

/**
 * The test file's own `describe` and `it` (from `@effect/vitest`), which register a part of the
 * judge there. Only the parts used are named, since that package's own types are flagged unstable.
 */
export interface Runner extends ConformanceRunner {
  readonly it: ConformanceRunner["it"] & {
    readonly live: LiveTest & {
      readonly skipIf: (condition: boolean) => LiveTest;
    };
  };
}

/**
 * Registers one side's part of the suite: each scenario it passes as a test of its own, and a test
 * that every scenario still pending on it fails. A side's scenarios are dealt over `parts` test
 * files (`part` counts from 0), so Vitest runs them on that many workers at once; the pending test
 * is registered by part 0 alone.
 */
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
            (scenario) =>
              // At the suite's own timeout, so a scenario that passes there is not counted failing.
              runScenario(scenario, TARGETS[side], SUITE_OPTIONS),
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
