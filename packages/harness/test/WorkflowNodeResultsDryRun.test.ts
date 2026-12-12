import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { NODE_DRY_RUN_ID, workflowSourceOf } from "../src/codemode/Prelude.ts";
import {
  dryRunLimits,
  dryRunWorkflow,
} from "../src/codemode/WorkflowDryRun.ts";
import { testLimit } from "./TestKit.ts";

const DRY_RUN_LIMIT = testLimit(20_000);

const dryRun = (text: string) =>
  dryRunWorkflow({
    name: "Recall",
    script: Option.getOrThrow(workflowSourceOf(text)),
    args: null,
    budgetTokens: Option.none(),
    limits: dryRunLimits(64 * 1024 * 1024),
  });

describe("agent() results and resume in a workflow's dry run", () => {
  it.effect(
    "answers a call with returns with null, and agent.try() with its outcome and a placeholder node id, placing every call",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(`export const meta = { name: "recall" };
const counted = await agent("Count the files.", { label: "Count", returns: { type: "object" } });
const first = await agent.try("Remember a word.", { label: "Remember" });
await agent("Recall it.", { label: "Recall " + String(counted) + " " + first.status + " " + first.node, resume: first.node });
return first;`);

        assert.deepStrictEqual(
          plan.sites.map((site) => [site.line, site.label]),
          [
            [2, "Count"],
            [3, "Remember"],
            [4, `Recall null ok ${NODE_DRY_RUN_ID}`],
          ]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a resumed call that also names a model, at its line",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          dryRun(`export const meta = { name: "recall" };
const first = await agent.try("Remember a word.");
await agent("Recall it.", { resume: first.node, model: "faux/faux-1" });`)
        );

        assert.deepStrictEqual(
          {
            reason: refused.reason,
            line: refused.line,
            named: refused.message.includes("drop model"),
          },
          { reason: "script_failed", line: Option.some(3), named: true }
        );
      }),
    DRY_RUN_LIMIT
  );
});
