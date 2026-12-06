import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Option, Result } from "effect";

import { slackened, testLimit } from "../EventuallyTestKit.ts";
import { DEFAULT_TOOL_OPTIONS } from "../subagents/SubagentTools.ts";
import type { SubagentToolOptions } from "../subagents/SubagentTools.ts";
import { runScenario } from "./conformance/HarnessConformance.ts";
import { piDurableTargetWith } from "./conformance/Targets.ts";
import { parseTranscript } from "./conformance/Transcript.ts";

const here = path.join(import.meta.dirname, "conformance", "tuned");

const TWICE_WINDOW_MILLIS = 1500;

const RELAY_TTL_MILLIS = 800;

const RESTART_WINDOW_MILLIS = 4500;

const RESTART_TIMEOUT = Duration.millis(3000);

const passes = (
  name: string,
  tuning: Partial<SubagentToolOptions>,
  timeout = slackened(Duration.seconds(5))
) =>
  Effect.gen(function* () {
    const scenario = Result.getOrThrow(
      parseTranscript(readFileSync(path.join(here, `${name}.ndjson`), "utf-8"))
    );

    const outcome = yield* runScenario(
      scenario,
      piDurableTargetWith({ ...DEFAULT_TOOL_OPTIONS, ...tuning }),
      { timeout, mutations: new Set(), awaitAtRest: false }
    );

    assert.deepStrictEqual(outcome.failure, Option.none());
  });

describe("a child's question to its parent, with short timings", () => {
  it.live(
    "a reporter that relays two questions gives each its own window",
    () =>
      passes("relay_asks_twice", { questionWindowMillis: TWICE_WINDOW_MILLIS }),
    testLimit(30_000)
  );

  it.live(
    "a relayed question nobody answers expires, and the run's own answer settles once",
    () => passes("relay_expires", { questionTtlMillis: RELAY_TTL_MILLIS }),
    testLimit(30_000)
  );

  it.live(
    "a relayed question's window keeps its placement across a restart",
    () =>
      passes(
        "relay_window_across_restart",
        { questionWindowMillis: RESTART_WINDOW_MILLIS },
        RESTART_TIMEOUT
      ),
    testLimit(30_000)
  );

  it.live(
    "an ask_parent question's window keeps its placement across a restart",
    () =>
      passes(
        "ask_parent_window_across_restart",
        { questionWindowMillis: RESTART_WINDOW_MILLIS },
        RESTART_TIMEOUT
      ),
    testLimit(30_000)
  );
});
