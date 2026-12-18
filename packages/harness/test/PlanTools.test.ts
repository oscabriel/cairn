import type { ThreadId } from "@cairn/domain/Ids";
import { PROPOSE_PLAN_TOOL, TODO_WRITE_TOOL } from "@cairn/domain/PlanTools";
import type { ThreadRole } from "@cairn/domain/Types";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { BASH } from "../src/tools/CodingTools.ts";
import {
  PROPOSE_PLAN_REFUSED_TEXT,
  PROPOSED_PLAN_TEXT,
} from "../src/tools/PlanTools.ts";
import type { Kit } from "./PiTestKit.ts";
import {
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PLAN_LIMIT = testLimit(30_000);

const PLAN = {
  title: "Rename the beds",
  markdown: "1. Rename `beds.ts`\n2. Run the tests",
};

const open = Effect.fnUntraced(function* (
  kit: Kit,
  id: string,
  role: ThreadRole = "project"
) {
  const { pi } = yield* kit.current;
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf("full-access"), role)
  );

  return { pi, threadId };
});

const planning = (kit: Kit, threadId: ThreadId) =>
  Effect.flatMap(kit.current, ({ port }) =>
    port.setInteractionMode({ threadId, interaction: "plan" })
  );

describe("the plan tools", () => {
  it.effect(
    "refuse arguments that do not match their parameters",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, threadId } = yield* open(kit, "thr_invalid");

        kit.faux.setResponses([
          toolTurn([
            [PROPOSE_PLAN_TOOL, { title: "  ", markdown: "steps" }],
            [
              TODO_WRITE_TOOL,
              { items: [{ content: "Plant", status: "done" }] },
            ],
          ]),
          textTurn("fixed"),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_invalid", "plan")
        );

        assert.include(texts[0], 'Validation failed for tool "propose_plan"');
        assert.include(texts[0], "title: expected to match");
        assert.include(texts[1], 'Validation failed for tool "todo_write"');
        assert.include(texts[1], "items.0.status: expected one of");
        assert.strictEqual(kit.faux.state.callCount, 2);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "answers each todo_write with the list it was given, not the one before",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, threadId } = yield* open(kit, "thr_todos");

        kit.faux.setResponses([
          toolTurn([
            [
              TODO_WRITE_TOOL,
              {
                items: [
                  { content: "Read the beds", status: "in_progress" },
                  { content: "Water the beds", status: "pending" },
                  { content: "Weed the beds", status: "pending" },
                ],
              },
            ],
          ]),
          toolTurn([
            [
              TODO_WRITE_TOOL,
              {
                items: [
                  { content: "Read the beds", status: "completed" },
                  { content: "Water the beds", status: "in_progress" },
                ],
              },
            ],
          ]),
          textTurn("done"),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_todos", "tend the beds")
        );

        assert.deepStrictEqual(texts, [
          "The todo list now has 3 steps, 0 completed. In progress: Read the beds",
          "The todo list now has 2 steps, 1 completed. In progress: Water the beds",
        ]);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "runs propose_plan in plan mode and ends the turn without another model request",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, threadId } = yield* open(kit, "thr_proposing");

        yield* planning(kit, threadId);
        kit.faux.setResponses([
          toolTurn([[PROPOSE_PLAN_TOOL, PLAN]]),
          textTurn("never asked"),
        ]);

        const entries = yield* runTurn(pi, threadId, "req_plan", "plan it");

        assert.deepStrictEqual(toolResultTexts(entries), [
          PROPOSED_PLAN_TEXT(PLAN.title),
        ]);
        assert.strictEqual(kit.faux.state.callCount, 1);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "names propose_plan in the plan mode refusal",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, threadId } = yield* open(kit, "thr_refused", "scratch");

        yield* planning(kit, threadId);
        kit.faux.setResponses([
          toolTurn([[BASH, { command: "echo hi" }]]),
          textTurn("ok"),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_refused", "do it")
        );

        assert.include(texts[0], `calling ${PROPOSE_PLAN_TOOL}`);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  for (const role of ["subagent", "workflow_node", "judge"] as const) {
    it.effect(
      `does not offer propose_plan to a ${role}, and refuses its call without ending the run`,
      () =>
        Effect.gen(function* () {
          const kit = yield* startKit();
          const { pi } = yield* kit.current;
          const threadId = thread(`thr_plan_refused_${role}`);
          const offered: Array<ReadonlyArray<string>> = [];
          const proposing: FauxResponseStep = (context) => {
            offered.push(
              getCurrentTools(context.messages).map((tool) => tool.name)
            );

            return toolTurn([
              [
                "codemode",
                {
                  code: `return await tools.${PROPOSE_PLAN_TOOL}(${JSON.stringify(PLAN)});`,
                },
              ],
            ]);
          };

          yield* pi.createConversation({
            ...specOf(threadId, kit.dir, permissionsOf("full-access")),
            role,
          });
          kit.faux.setResponses([proposing, textTurn("Reported instead.")]);

          const texts = toolResultTexts(
            yield* runTurn(pi, threadId, "req_plan_refused", "plan it")
          );

          assert.notInclude(offered[0] ?? [], PROPOSE_PLAN_TOOL);
          assert.include(texts.join("\n"), PROPOSE_PLAN_REFUSED_TEXT(role));
          assert.strictEqual(kit.faux.state.callCount, 2);
        }).pipe(Effect.scoped),
      PLAN_LIMIT
    );
  }
});
