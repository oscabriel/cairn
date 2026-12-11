import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { ASK_DRY_RUN_TEXT, workflowSourceOf } from "../src/codemode/Prelude.ts";
import {
  dryRunLimits,
  dryRunWorkflow,
} from "../src/codemode/WorkflowDryRun.ts";
import { testLimit } from "./TestKit.ts";

const DRY_RUN_LIMIT = testLimit(20_000);

const dryRun = (text: string) =>
  dryRunWorkflow({
    name: "Release",
    script: Option.getOrThrow(workflowSourceOf(text)),
    args: null,
    budgetTokens: Option.none(),
    limits: dryRunLimits(64 * 1024 * 1024),
  });

const asking = (request: string) => `export const meta = { name: "release" };
const picked = await ask(${request});
await agent("Prepare the " + picked.text + " branch.", { label: "Prepare " + picked.text + " as " + picked.choice });
return picked;`;

const reasoned = (request: string) =>
  dryRun(`export const meta = { name: "release" };
const picked = await ask(${request});
await agent("Ship " + picked.choice + ".", { label: picked.choice + " because " + picked.reason });
return picked;`);

describe("ask() in a workflow's dry run", () => {
  it.effect(
    "answers at once with the first choice and raises nothing",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(
          asking(
            `{ question: "Which branch?", choices: ["main", "release"], timeoutMinutes: 30 }`
          )
        );

        assert.deepStrictEqual(
          plan.sites.map((site) => site.label),
          ["Prepare main as main"]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "answers a question without choices with the placeholder text",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(asking(`{ question: "Which branch?" }`));

        assert.deepStrictEqual(
          plan.sites.map((site) => site.label),
          [`Prepare ${ASK_DRY_RUN_TEXT} as null`]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a question with more choices than the card shows, naming the limit",
    () =>
      Effect.gen(function* () {
        const choices = JSON.stringify(
          Array.from({ length: 10 }, (_, index) => `branch-${String(index)}`)
        );
        const refused = yield* Effect.flip(
          dryRun(asking(`{ question: "Which branch?", choices: ${choices} }`))
        );

        assert.deepStrictEqual(
          {
            reason: refused.reason,
            line: refused.line,
            limit: refused.message.includes(
              "the question card shows at most 9 choices and got 10"
            ),
          },
          { reason: "script_failed", line: Option.some(2), limit: true }
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "answers a choice that needs a reason with the placeholder reason, and none for a choice that does not",
    () =>
      Effect.gen(function* () {
        const everyChoice = yield* reasoned(
          `{ question: "Ship it?", choices: ["no", "yes"], reasonRequired: true }`
        );
        const namedChoice = yield* reasoned(
          `{ question: "Ship it?", choices: ["no", "yes"], reasonRequired: ["yes"] }`
        );

        assert.deepStrictEqual(
          [...everyChoice.sites, ...namedChoice.sites].map(
            (site) => site.label
          ),
          [`no because ${ASK_DRY_RUN_TEXT}`, "no because null"]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a reasonRequired that names a choice the question does not offer",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          dryRun(
            asking(
              `{ question: "Which branch?", choices: ["main"], reasonRequired: ["release"] }`
            )
          )
        );

        assert.deepStrictEqual(
          {
            reason: refused.reason,
            line: refused.line,
            named: refused.message.includes(
              "ask({ reasonRequired }): reasonRequired is true or a list of the question's own choices"
            ),
          },
          { reason: "script_failed", line: Option.some(2), named: true }
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "takes reasonRequired: false as a plain question",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(
          asking(
            `{ question: "Which branch?", choices: ["main"], reasonRequired: false }`
          )
        );

        assert.deepStrictEqual(
          plan.sites.map((site) => site.label),
          ["Prepare main as main"]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a timeout that is not a positive number of minutes",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          dryRun(asking(`{ question: "Which branch?", timeoutMinutes: 0 }`))
        );

        assert.deepStrictEqual(
          {
            reason: refused.reason,
            named: refused.message.includes("ask({ timeoutMinutes })"),
          },
          { reason: "script_failed", named: true }
        );
      }),
    DRY_RUN_LIMIT
  );
});
