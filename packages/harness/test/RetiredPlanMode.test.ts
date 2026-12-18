import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { WorkflowId } from "@cairn/domain/Ids";
import { SUBAGENT_STATUS_TOOL } from "@cairn/domain/SubagentTools";
import type { PermissionMode, ThreadRole } from "@cairn/domain/Types";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Ref } from "effect";

import { RETIRED_PLAN_GATE_MEMO } from "../src/codemode/Codemode.ts";
import { scriptHash } from "../src/codemode/Prelude.ts";
import { durable } from "../src/pi/Durable.ts";
import type { OrderedExtension } from "../src/pi/ExtensionOrder.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { bindingOf, migrateThreadDoc, ThreadDoc } from "../src/pi/ThreadDoc.ts";
import type { ThreadDocState } from "../src/pi/ThreadDoc.ts";
import {
  GATE_DECISION_MEMO,
  READ_ONLY_REFUSAL,
} from "../src/tools/ApprovalGate.ts";
import { BASH, READ_FILE, WRITE_FILE } from "../src/tools/CodingTools.ts";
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

const WORKFLOW = `export const meta = { name: "builder" };
const answer = await agent("make the change", { label: "builder" });
return { answer };`;

const openIn = Effect.fnUntraced(function* (
  kit: Kit,
  id: string,
  mode: PermissionMode,
  role: ThreadRole = "scratch",
  allow: ReadonlyArray<string> = []
) {
  const { pi } = yield* kit.current;
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf(mode, allow), role)
  );

  return threadId;
});

const rewriteDoc = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  write: (doc: ThreadDocState) => void
) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);

    yield* durable("rewrite-doc", async (context) => {
      await pi.harness.commit(async (tx) => {
        write(await tx.doc(ThreadDoc, conversationId));
      }, context);
    });
  });

const leaveInPlanMode = (pi: PiHarness["Service"], threadId: ThreadId) =>
  rewriteDoc(pi, threadId, (doc) => {
    doc.interaction = "plan";
  });

const docOf = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);

    return yield* durable(
      "thread-doc",
      async (context) =>
        await pi.harness.snapshot(ThreadDoc, conversationId, context)
    );
  });

const permissionsIn = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.map(docOf(pi, threadId), (doc) => bindingOf(doc).permissions);

const boundBy = (threadId: ThreadId, heldByPlanMode: boolean) => ({
  threadId,
  role: "scratch" as const,
  origin: Option.none(),
  projectTitle: Option.none(),
  heldByPlanMode,
});

const keptAs = (fields: object) => ({
  threadId: "thr_kept",
  permissions: { mode: "full-access", allow: ["bash"] },
  role: "scratch",
  origin: null,
  projectTitle: null,
  ...fields,
});

const readAs = (version: number, fields: object = {}) =>
  bindingOf(migrateThreadDoc(keptAs(fields), version)).permissions;

describe("a conversation kept while threads had a plan mode", () => {
  it("reads plan, and any mode it cannot read, as read only, and default as its own permissions", () => {
    const held = { mode: "read-only", allow: ["bash"] };
    const own = { mode: "full-access", allow: ["bash"] };

    assert.deepStrictEqual(
      {
        beforePlanMode: [readAs(1), readAs(2)],
        planning: [
          readAs(3, { interaction: "plan" }),
          readAs(4, { interaction: "plan" }),
        ],
        unreadable: [
          readAs(3, { interaction: "scheming" }),
          readAs(3),
          readAs(4),
        ],
        acting: [
          readAs(3, { interaction: "default" }),
          readAs(4, { interaction: "default" }),
        ],
      },
      {
        beforePlanMode: [own, own],
        planning: [held, held],
        unreadable: [held, held, held],
        acting: [own, own],
      }
    );
  });

  it.effect(
    "refuses a write from its first call after a restart, from the model and from code mode, and still reads",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi: before } = yield* kit.current;
        const threadId = yield* openIn(kit, "thr_planned", "full-access");
        const marker = path.join(kit.dir, "ran.txt");

        writeFileSync(path.join(kit.dir, "notes.txt"), "kept notes");
        yield* leaveInPlanMode(before, threadId);

        const { pi } = yield* kit.crashAndReopen;

        kit.faux.setResponses([
          toolTurn([
            [BASH, { command: `touch ${marker}` }],
            [WRITE_FILE, { path: "ran.txt", content: "n" }],
            [
              CODEMODE_TOOL,
              {
                code: `return await tools.${BASH}({ command: ${JSON.stringify(`touch ${marker}`)} });`,
              },
            ],
            [READ_FILE, { path: "notes.txt" }],
          ]),
          textTurn("noted"),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_first", "touch it")
        );

        assert.deepStrictEqual(
          {
            refused: texts
              .slice(0, 3)
              .map((text) => text.includes(READ_ONLY_REFUSAL)),
            read: texts[3]?.includes("kept notes"),
            ran: existsSync(marker),
            asked: yield* Queue.size(kit.approvals.requests),
          },
          { refused: [true, true, true], read: true, ran: false, asked: 0 }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("acts as before a restart when it had left plan mode", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi: before } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        "thr_toggled",
        "full-access",
        "scratch",
        ["bash"]
      );
      const marker = path.join(kit.dir, "acted.txt");

      yield* leaveInPlanMode(before, threadId);
      yield* rewriteDoc(before, threadId, (doc) => {
        doc.interaction = "default";
      });

      const kept = yield* docOf(before, threadId);
      const { pi } = yield* kit.crashAndReopen;

      yield* pi.rebindRole(boundBy(threadId, false));
      assert.deepStrictEqual(yield* docOf(pi, threadId), kept);

      kit.faux.setResponses([
        toolTurn([[BASH, { command: `touch ${marker}` }]]),
        textTurn("done"),
      ]);
      yield* runTurn(pi, threadId, "req_toggled", "touch it");

      assert.isTrue(existsSync(marker));
    }).pipe(Effect.scoped)
  );

  it.effect("refuses a call the user accepts after the restart", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi: before } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        "thr_parked",
        "approval-required",
        "subagent"
      );

      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "parked.txt", content: "p" }]]),
        textTurn("done"),
      ]);
      yield* before.submitTurn({
        threadId,
        requestId: request("req_parked"),
        kind: "follow_up",
        inputKind: "user",
        text: Option.some("write it"),
        attachments: [],
      });

      const asked = yield* Queue.take(kit.approvals.requests);

      yield* leaveInPlanMode(before, threadId);

      const { pi } = yield* kit.crashAndReopen;

      yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_parked"),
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

      const [text = ""] = toolResultTexts(yield* pi.readEntries(threadId));

      assert.include(text, READ_ONLY_REFUSAL);
      assert.isFalse(existsSync(path.join(kit.dir, "parked.txt")));
    }).pipe(Effect.scoped)
  );

  it.effect("acts again once the user picks a wider mode", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, port } = yield* kit.current;
      const threadId = yield* openIn(kit, "thr_widened", "full-access");

      yield* leaveInPlanMode(pi, threadId);

      const held = yield* permissionsIn(pi, threadId);

      yield* port.setPermissions({
        threadId,
        permissions: permissionsOf("full-access"),
      });

      assert.deepStrictEqual(
        [held.mode, (yield* permissionsIn(pi, threadId)).mode],
        ["read-only", "full-access"]
      );
    }).pipe(Effect.scoped)
  );
});

describe("binding a thread's conversation at boot", () => {
  it.effect(
    "makes the conversation read only when its record was in plan mode, once, and keeps its allowed tools",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          "thr_record_held",
          "full-access",
          "scratch",
          ["bash"]
        );
        const first = yield* pi.rebindRole(boundBy(threadId, true));
        const second = yield* pi.rebindRole(boundBy(threadId, true));

        assert.deepStrictEqual(
          {
            rebound: [first, second],
            permissions: yield* permissionsIn(pi, threadId),
          },
          {
            rebound: ["changed", "unchanged"],
            permissions: { mode: "read-only", allow: ["bash"] },
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "widens neither a read-only conversation nor one still in plan mode when the record was not in it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const readOnly = yield* openIn(kit, "thr_read_only", "read-only");
        const planned = yield* openIn(kit, "thr_doc_held", "full-access");

        yield* leaveInPlanMode(pi, planned);
        yield* pi.rebindRole(boundBy(readOnly, false));
        yield* pi.rebindRole(boundBy(planned, false));

        assert.deepStrictEqual(
          [
            (yield* permissionsIn(pi, readOnly)).mode,
            (yield* permissionsIn(pi, planned)).mode,
          ],
          ["read-only", "read-only"]
        );
      }).pipe(Effect.scoped)
  );
});

const refusedInPlanMode: OrderedExtension = {
  key: "roleGate",
  extension: defineExtension({
    name: "test.refused-in-plan-mode",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          await (call.name === CODEMODE_TOOL
            ? api.memo(RETIRED_PLAN_GATE_MEMO, true, context)
            : api.memo(GATE_DECISION_MEMO, "plan", context));
        },
      }),
    ],
  }),
};

describe("a call refused in plan mode before a restart", () => {
  it.effect(
    "stays refused when its gate runs again in a thread that may act",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ extensions: [refusedInPlanMode] });
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(kit, "thr_memo", "full-access");
        const marker = path.join(kit.dir, "memo.txt");

        kit.faux.setResponses([
          toolTurn([
            [BASH, { command: `touch ${marker}` }],
            [SUBAGENT_STATUS_TOOL, {}],
          ]),
          textTurn("noted"),
        ]);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_memo", "touch it")
        );

        assert.deepStrictEqual(
          {
            refused: texts.map((text) => text.includes(READ_ONLY_REFUSAL)),
            ran: existsSync(marker),
          },
          { refused: [true, true], ran: false }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("does not start an approved workflow", () =>
    Effect.gen(function* () {
      const kit = yield* startKit({ extensions: [refusedInPlanMode] });
      const { pi } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        "thr_memo_workflow",
        "full-access",
        "project"
      );

      yield* Ref.set(
        kit.workflow.launches,
        new Map([
          [
            threadId,
            {
              workflowId: WorkflowId.make("wf_memo"),
              scriptHash: scriptHash(WORKFLOW),
              args: null,
              budgetTokens: Option.none(),
              sample: Option.none(),
            },
          ],
        ])
      );
      kit.faux.setResponses([
        toolTurn([[CODEMODE_TOOL, { code: WORKFLOW }]]),
        textTurn("noted"),
      ]);
      yield* runTurn(pi, threadId, "req_memo_workflow", "run it");

      assert.deepStrictEqual(
        [
          yield* Ref.get(kit.workflow.binds),
          yield* Ref.get(kit.workflow.nodeCalls),
        ],
        [[], []]
      );
    }).pipe(Effect.scoped)
  );
});
