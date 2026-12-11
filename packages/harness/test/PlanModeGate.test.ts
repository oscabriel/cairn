import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import {
  SUBAGENT_SPAWN_TOOL,
  WORKFLOW_PLAN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue } from "effect";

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

const openIn = Effect.fnUntraced(function* (
  kit: Kit,
  pi: PiHarness["Service"],
  id: string,
  mode: "approval-required" | "full-access"
) {
  const threadId = thread(id);

  yield* pi.createConversation(specOf(threadId, kit.dir, permissionsOf(mode)));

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
          "approval-required"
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
      const threadId = yield* openIn(kit, pi, "thr_acting", "full-access");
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
      const threadId = yield* openIn(kit, pi, "thr_scripted", "full-access");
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
