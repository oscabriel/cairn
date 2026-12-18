import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { WorkflowId } from "@cairn/domain/Ids";
import {
  SUBAGENT_SPAWN_TOOL,
  WORKFLOW_PLAN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { ThreadRole } from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Ref } from "effect";

import { scriptHash } from "../src/codemode/Prelude.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  bindingOf,
  migrateThreadDoc,
  THREAD_DOC_VERSION,
} from "../src/pi/ThreadDoc.ts";
import {
  BASH,
  EDIT_FILE,
  READ_FILE,
  WRITE_FILE,
} from "../src/tools/CodingTools.ts";
import { planModeRefuses } from "../src/tools/ToolAction.ts";
import type { Kit } from "./PiTestKit.ts";
import {
  permissionsOf,
  request,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";

const CODEMODE_TOOL = "codemode";

const PLAN_MARK = "This thread is in plan mode";

const WORKFLOW = `export const meta = { name: "builder" };
const answer = await agent("make the change", { label: "builder" });
return { answer };`;

const APPROVING_WORKFLOW = `export const meta = { name: "held" };
const ok = await approve({ summary: "go on?" });
const answer = await agent("make the change", { label: "after" });
return { ok, answer };`;

const approveLaunch = (kit: Kit, threadId: ThreadId, source: string) =>
  Ref.set(
    kit.workflow.launches,
    new Map([
      [
        threadId,
        {
          workflowId: WorkflowId.make("wf_planned"),
          scriptHash: scriptHash(source),
          args: null,
          budgetTokens: Option.none(),
          sample: Option.none(),
        },
      ],
    ])
  );

const agentCalls = (kit: Kit) =>
  Effect.map(
    Ref.get(kit.workflow.nodeCalls),
    (calls) => calls.filter((call) => call.name === "agent").length
  );

const openIn = Effect.fnUntraced(function* (
  kit: Kit,
  pi: PiHarness["Service"],
  id: string,
  mode: "approval-required" | "full-access",
  role: ThreadRole = "project"
) {
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf(mode), role)
  );

  return threadId;
});

const planning = (
  kit: Kit,
  threadId: ThreadId,
  interaction: "default" | "plan"
) =>
  Effect.flatMap(kit.current, ({ port }) =>
    port.setInteractionMode({ threadId, interaction })
  );

const codemodeTexts = (entries: ReadonlyArray<EntryRecord>): string =>
  entries
    .flatMap((entry) =>
      entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
    )
    .flatMap((message) =>
      message.role === "toolResult" && message.toolName === CODEMODE_TOOL
        ? message.content.flatMap((part) =>
            part.type === "text" ? [part.text] : []
          )
        : []
    )
    .join("\n");

describe("plan mode at the approval gate", () => {
  it("refuses edits, commands and delegation in plan mode, and nothing in the default mode", () => {
    assert.deepStrictEqual(
      [
        planModeRefuses("plan", BASH, Option.some("execute")),
        planModeRefuses("plan", WRITE_FILE, Option.some("edit")),
        planModeRefuses("plan", READ_FILE, Option.some("read")),
        planModeRefuses("plan", SUBAGENT_SPAWN_TOOL, Option.none()),
        planModeRefuses("plan", WORKFLOW_PLAN_TOOL, Option.none()),
        planModeRefuses("plan", "subagent_status", Option.none()),
        planModeRefuses("default", BASH, Option.some("execute")),
        planModeRefuses("default", SUBAGENT_SPAWN_TOOL, Option.none()),
      ],
      [true, true, false, true, true, false, false, false]
    );
  });

  it.effect(
    "blocks bash, write and edit with the plan text, asks nothing, and still reads",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          pi,
          "thr_planning",
          "approval-required",
          "scratch"
        );
        const marker = path.join(kit.dir, "ran.txt");

        writeFileSync(path.join(kit.dir, "notes.txt"), "kept notes");
        yield* planning(kit, threadId, "plan");
        kit.faux.setResponses([
          toolTurn([
            [READ_FILE, { path: "notes.txt" }],
            [BASH, { command: `echo ran > ${marker}` }],
            [WRITE_FILE, { path: "new.txt", content: "n" }],
            [
              EDIT_FILE,
              { path: "notes.txt", oldText: "kept", newText: "changed" },
            ],
          ]),
          textTurn("Here is the plan."),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_plan", "plan the change")
        );

        assert.include(texts[0], "kept notes");
        assert.include(texts[1], PLAN_MARK);
        assert.include(texts[2], PLAN_MARK);
        assert.include(texts[3], PLAN_MARK);
        assert.isFalse(existsSync(marker));
        assert.isFalse(existsSync(path.join(kit.dir, "new.txt")));
        assert.strictEqual(
          readFileSync(path.join(kit.dir, "notes.txt"), "utf-8"),
          "kept notes"
        );
        assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
      }).pipe(Effect.scoped)
  );

  it.effect("lets the thread act again once plan mode is off", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        pi,
        "thr_acting",
        "full-access",
        "scratch"
      );
      const marker = path.join(kit.dir, "acted.txt");

      yield* planning(kit, threadId, "plan");
      kit.faux.setResponses([
        toolTurn([[BASH, { command: `echo acted > ${marker}` }]]),
        textTurn("planned"),
        toolTurn([[BASH, { command: `echo acted > ${marker}` }]]),
        textTurn("done"),
      ]);

      const planned = toolResultTexts(
        yield* runTurn(pi, threadId, "req_first", "plan it")
      );

      assert.include(planned[0], PLAN_MARK);
      assert.isFalse(existsSync(marker));

      yield* planning(kit, threadId, "default");
      yield* runTurn(pi, threadId, "req_second", "do it");

      assert.strictEqual(readFileSync(marker, "utf-8").trim(), "acted");
    }).pipe(Effect.scoped)
  );

  it.effect("blocks a command a code-mode script calls in plan mode", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        pi,
        "thr_scripted",
        "full-access",
        "scratch"
      );
      const marker = path.join(kit.dir, "scripted.txt");

      yield* planning(kit, threadId, "plan");
      kit.faux.setResponses([
        toolTurn([
          [
            CODEMODE_TOOL,
            {
              code: `return await tools.${BASH}({ command: ${JSON.stringify(`echo scripted > ${marker}`)} });`,
            },
          ],
        ]),
        textTurn("planned"),
      ]);

      const entries = yield* runTurn(pi, threadId, "req_script", "plan it");

      assert.include(codemodeTexts(entries), "plan mode");
      assert.isFalse(existsSync(marker));
    }).pipe(Effect.scoped)
  );

  it.effect(
    "tells a project thread in plan mode that it plans from what it holds and reads no files",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          pi,
          "thr_planning_project",
          "full-access"
        );

        yield* planning(kit, threadId, "plan");
        kit.faux.setResponses([
          toolTurn([
            [
              SUBAGENT_SPAWN_TOOL,
              { title: "Survey", task: "Survey the beds." },
            ],
          ]),
          textTurn("Here is the plan."),
        ]);

        const [text = ""] = toolResultTexts(
          yield* runTurn(pi, threadId, "req_plan_project", "plan the change")
        );

        assert.deepStrictEqual(
          {
            planned: text.includes(PLAN_MARK),
            noReads: text.includes(
              "has no tool that reads the project's files"
            ),
            claimsReads: text.includes("you read and think"),
          },
          { planned: true, noReads: true, claimsReads: false }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("blocks an approved workflow script in plan mode", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openIn(kit, pi, "thr_workflow", "full-access");

      yield* approveLaunch(kit, threadId, WORKFLOW);
      yield* planning(kit, threadId, "plan");
      kit.faux.setResponses([
        toolTurn([[CODEMODE_TOOL, { code: WORKFLOW }]]),
        textTurn("planned"),
      ]);

      const entries = yield* runTurn(pi, threadId, "req_workflow", "run it");

      assert.include(codemodeTexts(entries), PLAN_MARK);
      assert.deepStrictEqual(yield* Ref.get(kit.workflow.binds), []);
      assert.deepStrictEqual(yield* Ref.get(kit.workflow.nodeCalls), []);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "blocks the agent node of a running workflow once plan mode is on",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(kit, pi, "thr_held", "full-access");

        yield* approveLaunch(kit, threadId, APPROVING_WORKFLOW);
        kit.faux.setResponses([
          toolTurn([[CODEMODE_TOOL, { code: APPROVING_WORKFLOW }]]),
          textTurn("planned"),
        ]);
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_held"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("run it"),
          attachments: [],
        });

        const asked = yield* Queue.take(kit.approvals.requests);

        yield* planning(kit, threadId, "plan");
        yield* pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_held"),
          signal: {
            _tag: "Answered",
            kind: "tool_gate",
            answer: {
              _tag: "tool_gate",
              decision: "accept_once",
              note: Option.none(),
              refusedReadOnly: false,
            },
          },
        });
        yield* pi.waitForIdle(threadId);

        assert.include(
          codemodeTexts(yield* pi.readEntries(threadId)),
          '"answer":null'
        );
        assert.strictEqual(yield* agentCalls(kit), 0);
      }).pipe(Effect.scoped)
  );

  it("reads a thread doc kept before plan mode as the default mode, and an unreadable mode as plan", () => {
    const kept = {
      threadId: "thr_kept",
      permissions: { mode: "full-access", allow: [] },
      role: "project",
      origin: null,
      projectTitle: null,
    };

    assert.deepStrictEqual(
      [
        bindingOf(migrateThreadDoc(kept, 2)).interaction,
        bindingOf(
          migrateThreadDoc({ ...kept, interaction: "plan" }, THREAD_DOC_VERSION)
        ).interaction,
        bindingOf(
          migrateThreadDoc(
            { ...kept, interaction: "scheming" },
            THREAD_DOC_VERSION
          )
        ).interaction,
      ],
      ["default", "plan", "plan"]
    );
  });
});
