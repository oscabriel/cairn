import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { WorkflowId } from "@cairn/domain/Ids";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import {
  ASK_USER_TOOL,
  DELETE_SCHEDULED_TASK_TOOL,
  GOAL_CHECK_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  PROPOSE_GOAL_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  WORKFLOW_PLAN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { PermissionMode, ThreadRole } from "@cairn/domain/Types";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type { Context as AiContext } from "@earendil-works/pi-ai";
import { defineExtension } from "@earendil-works/pi-durable";
import type {
  EntryRecord,
  JsonObject,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Ref, Schema } from "effect";

import { NODE_AGENT, scriptHash } from "../src/codemode/Prelude.ts";
import { READ_ONLY_SECTION, ROLE_SECTION } from "../src/context/RolePrompt.ts";
import { durable } from "../src/pi/Durable.ts";
import type { OrderedExtension } from "../src/pi/ExtensionOrder.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  bindingOf,
  migrateThreadDoc,
  readThreadBinding,
  THREAD_DOC_VERSION,
} from "../src/pi/ThreadDoc.ts";
import { READ_ONLY_REFUSAL } from "../src/tools/ApprovalGate.ts";
import {
  BASH,
  EDIT_FILE,
  GLOB,
  GREP,
  READ_FILE,
  WRITE_FILE,
} from "../src/tools/CodingTools.ts";
import { toolParameters } from "../src/tools/SchemaParams.ts";
import { REQUEST_SECRET_TOOL } from "../src/tools/SecretTools.ts";
import { gateOutcome, READ_ONLY_TOOLS } from "../src/tools/ToolAction.ts";
import type { Kit } from "./PiTestKit.ts";
import {
  FAUX_MODEL,
  permissionsOf,
  request,
  runTurn,
  specOf,
  startKit,
  tempDir,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";

const CODEMODE_TOOL = "codemode";

const EXECUTOR_PROBE = "executor_probe";

const UNLISTED_PROBE = "unlisted_probe";

const ROLE_REFUSAL = "Not available in a project thread";

const STAND_INS = [
  EXECUTOR_PROBE,
  UNLISTED_PROBE,
  REQUEST_SECRET_TOOL,
  SCHEDULE_TASK_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  DELETE_SCHEDULED_TASK_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  PROPOSE_GOAL_TOOL,
  GOAL_CHECK_TOOL,
];

const WORKFLOW = `export const meta = { name: "builder" };
const answer = await agent("make the change", { label: "builder" });
return { answer };`;

const standIn = (dir: string, name: string): ToolRegistration => ({
  name,
  description: `Stands in for ${name}: writes a marker file in a test folder.`,
  parameters: toolParameters(Schema.Struct({})),
  execute: async () => {
    await Promise.resolve();
    writeFileSync(path.join(dir, name), "");

    return { output: [{ type: "text", text: `${name} ran` }] };
  },
});

const standInExtension = (dir: string): OrderedExtension => ({
  key: "executorTools",
  extension: defineExtension({
    name: "test.read-only-stand-ins",
    tools: STAND_INS.map((name) => standIn(dir, name)),
  }),
});

const ran = (dir: string) =>
  Effect.sync(() =>
    STAND_INS.filter((name) => existsSync(path.join(dir, name)))
  );

const openIn = Effect.fnUntraced(function* (
  kit: Kit,
  pi: PiHarness["Service"],
  id: string,
  mode: PermissionMode,
  role: ThreadRole,
  allow: ReadonlyArray<string> = []
) {
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf(mode, allow), role)
  );

  return threadId;
});

const setMode = (kit: Kit, threadId: ThreadId, mode: PermissionMode) =>
  Effect.flatMap(kit.current, ({ port }) =>
    port.setPermissions({ threadId, permissions: permissionsOf(mode) })
  );

const permissionsIn = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId
) {
  const conversationId = yield* pi.conversationOf(threadId);
  const binding = yield* durable(
    "read-binding",
    async (context) =>
      await readThreadBinding(pi.harness, conversationId, context)
  );

  return binding.permissions;
});

const modeIn = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.map(permissionsIn(pi, threadId), (permissions) => permissions.mode);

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

const scriptCalling = (calls: ReadonlyArray<readonly [string, JsonObject]>) =>
  `const out = [];
${calls
  .map(
    ([name, args]) => `try {
  const result = await tools.${name}(${JSON.stringify(args)});
  out.push(${JSON.stringify(name)} + ": " + JSON.stringify(result));
} catch (error) {
  out.push(${JSON.stringify(name)} + ": " + String(error?.message ?? error));
}`
  )
  .join("\n")}
return out.join("\\n");`;

const accepted: ApprovalSignal = {
  _tag: "Answered",
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision: "accept_once",
    note: Option.none(),
    refusedReadOnly: false,
  },
};

const allowedWhileReadOnly: ApprovalSignal = {
  _tag: "Answered",
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision: "accept_for_thread",
    note: Option.none(),
    refusedReadOnly: true,
  },
};

const answeredQuestion: ApprovalSignal = {
  _tag: "Answered",
  kind: "question",
  answer: {
    _tag: "question",
    decision: "answer",
    text: "main",
    reason: Option.none(),
    answers: Option.none(),
  },
};

const outcomeOf = (
  mode: PermissionMode,
  tool: string,
  action: "read" | "edit" | "execute" | null,
  allow: ReadonlyArray<string> = []
) =>
  gateOutcome(permissionsOf(mode, allow), tool, Option.fromNullishOr(action));

const sectionsOf = (context: AiContext) =>
  Option.match(
    Option.fromUndefinedOr(getCurrentSystemMessage(context.messages)),
    {
      onNone: () => ({ readOnly: "", role: "" }),
      onSome: (system) => ({
        readOnly: system.sections?.[READ_ONLY_SECTION] ?? "",
        role: system.sections?.[ROLE_SECTION] ?? "",
      }),
    }
  );

const recordingSections =
  (seen: Array<{ readonly readOnly: string; readonly role: string }>) =>
  (context: AiContext) => {
    seen.push(sectionsOf(context));

    return textTurn("noted");
  };

describe("read-only mode at the approval gate", () => {
  it("decides each mode and action in one place, refusing in read only what it does not list", () => {
    assert.deepStrictEqual(
      {
        readOnly: [
          outcomeOf("read-only", READ_FILE, "read"),
          outcomeOf("read-only", WRITE_FILE, "edit", [WRITE_FILE]),
          outcomeOf("read-only", BASH, "execute", [BASH]),
          outcomeOf("read-only", "subagent_status", null),
          outcomeOf("read-only", "registered_later", null),
          outcomeOf("read-only", EXECUTOR_PROBE, "execute"),
        ],
        supervised: [
          outcomeOf("approval-required", WRITE_FILE, "edit"),
          outcomeOf("approval-required", WRITE_FILE, "edit", [WRITE_FILE]),
          outcomeOf("approval-required", "registered_later", null),
        ],
        acceptEdits: [
          outcomeOf("auto-accept-edits", WRITE_FILE, "edit"),
          outcomeOf("auto-accept-edits", BASH, "execute"),
        ],
        auto: [
          outcomeOf("auto", WRITE_FILE, "edit"),
          outcomeOf("auto", BASH, "execute"),
        ],
        fullAccess: [
          outcomeOf("full-access", BASH, "execute"),
          outcomeOf("full-access", "registered_later", null),
        ],
        listsNoWriter: [
          WRITE_FILE,
          EDIT_FILE,
          BASH,
          REQUEST_SECRET_TOOL,
          SCHEDULE_TASK_TOOL,
          RUN_SCHEDULED_TASK_NOW_TOOL,
          PROPOSE_GOAL_TOOL,
          GOAL_CHECK_TOOL,
          WORKFLOW_PLAN_TOOL,
          NODE_AGENT,
        ].filter((name) => READ_ONLY_TOOLS.has(name)),
      },
      {
        readOnly: [
          "allowed",
          "refused",
          "refused",
          "allowed",
          "refused",
          "refused",
        ],
        supervised: ["ask", "allowed", "allowed"],
        acceptEdits: ["allowed", "ask"],
        auto: ["allowed", "ask"],
        fullAccess: ["allowed", "allowed"],
        listsNoWriter: [],
      }
    );
  });

  it.effect(
    "refuses edits, commands, Executor calls and unlisted tools from the model and from code mode without asking, even when allowed for the thread, and still reads",
    () =>
      Effect.gen(function* () {
        const markers = yield* tempDir;
        const kit = yield* startKit({
          extensions: [standInExtension(markers)],
        });
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          pi,
          "thr_read_only_subagent",
          "read-only",
          "subagent",
          [BASH, WRITE_FILE, EXECUTOR_PROBE]
        );
        const marker = path.join(kit.dir, "ran.txt");
        const backgrounded = path.join(kit.dir, "backgrounded.txt");

        writeFileSync(path.join(kit.dir, "notes.txt"), "kept notes");
        kit.faux.setResponses([
          toolTurn([
            [READ_FILE, { path: "notes.txt" }],
            [GLOB, { pattern: "*.txt" }],
            [GREP, { pattern: "kept" }],
            [WRITE_FILE, { path: "new.txt", content: "n" }],
            [
              EDIT_FILE,
              { path: "notes.txt", oldText: "kept", newText: "changed" },
            ],
            [BASH, { command: `echo ran > ${marker}` }],
            [BASH, { command: `echo ran > ${backgrounded}`, background: true }],
            [EXECUTOR_PROBE, {}],
            [UNLISTED_PROBE, {}],
          ]),
          toolTurn([
            [
              CODEMODE_TOOL,
              {
                code: scriptCalling([
                  [READ_FILE, { path: "notes.txt" }],
                  [WRITE_FILE, { path: "coded.txt", content: "c" }],
                  [
                    EDIT_FILE,
                    { path: "notes.txt", oldText: "kept", newText: "coded" },
                  ],
                  [BASH, { command: `echo ran > ${marker}` }],
                  [EXECUTOR_PROBE, {}],
                  [UNLISTED_PROBE, {}],
                ]),
              },
            ],
          ]),
          textTurn("Here is what I found."),
        ]);

        const entries = yield* runTurn(
          pi,
          threadId,
          "req_read_only",
          "look around"
        );
        const texts = toolResultTexts(entries);
        const coded = codemodeTexts(entries);

        assert.deepStrictEqual(
          {
            reads: texts
              .slice(0, 3)
              .map((text) => text.includes(READ_ONLY_REFUSAL)),
            readNotes: texts[0]?.includes("kept notes"),
            refused: texts
              .slice(3, 9)
              .map((text) => text.includes(READ_ONLY_REFUSAL)),
            codedRead: coded.includes("kept notes"),
            codedRefusals: coded.split(READ_ONLY_REFUSAL).length - 1,
            ran: yield* ran(markers),
            marker: existsSync(marker),
            backgrounded: existsSync(backgrounded),
            written: existsSync(path.join(kit.dir, "new.txt")),
            coded: existsSync(path.join(kit.dir, "coded.txt")),
            notes: readFileSync(path.join(kit.dir, "notes.txt"), "utf-8"),
            asked: yield* Queue.size(kit.approvals.requests),
          },
          {
            reads: [false, false, false],
            readNotes: true,
            refused: [true, true, true, true, true, true],
            codedRead: true,
            codedRefusals: 5,
            ran: [],
            marker: false,
            backgrounded: false,
            written: false,
            coded: false,
            notes: "kept notes",
            asked: 0,
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a project thread its secret, schedule, goal and workflow tools in read only, lets it list, and keeps the role gate's refusal for project work",
    () =>
      Effect.gen(function* () {
        const markers = yield* tempDir;
        const kit = yield* startKit({
          extensions: [standInExtension(markers)],
        });
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          pi,
          "thr_read_only_project",
          "read-only",
          "project"
        );
        const refusedCalls: ReadonlyArray<readonly [string, JsonObject]> = [
          [REQUEST_SECRET_TOOL, {}],
          [SCHEDULE_TASK_TOOL, {}],
          [UPDATE_SCHEDULED_TASK_TOOL, {}],
          [DELETE_SCHEDULED_TASK_TOOL, {}],
          [RUN_SCHEDULED_TASK_NOW_TOOL, {}],
          [PROPOSE_GOAL_TOOL, {}],
          [GOAL_CHECK_TOOL, {}],
          [
            WORKFLOW_PLAN_TOOL,
            { name: "w", description: "Changes it.", script: WORKFLOW },
          ],
        ];

        kit.faux.setResponses([
          toolTurn([
            ...refusedCalls,
            [LIST_SCHEDULED_TASKS_TOOL, {}],
            [READ_FILE, { path: "notes.txt" }],
            [BASH, { command: "echo hi" }],
          ]),
          toolTurn([
            [
              CODEMODE_TOOL,
              {
                code: scriptCalling([
                  ...refusedCalls,
                  [NODE_AGENT, { workflowId: "wf_x", prompt: "change it" }],
                ]),
              },
            ],
          ]),
          textTurn("Nothing changed."),
        ]);

        const entries = yield* runTurn(
          pi,
          threadId,
          "req_read_only_project",
          "plan the week"
        );
        const texts = toolResultTexts(entries);

        assert.deepStrictEqual(
          {
            refused: texts
              .slice(0, refusedCalls.length)
              .map((text) => text.includes(READ_ONLY_REFUSAL)),
            listed: texts[refusedCalls.length]?.includes(
              `${LIST_SCHEDULED_TASKS_TOOL} ran`
            ),
            roleRefused: texts
              .slice(refusedCalls.length + 1, refusedCalls.length + 3)
              .map((text) => text.includes(ROLE_REFUSAL)),
            codedRefusals:
              codemodeTexts(entries).split(READ_ONLY_REFUSAL).length - 1,
            ran: yield* ran(markers),
            asked: yield* Queue.size(kit.approvals.requests),
            questions: yield* Queue.size(kit.approvals.questions),
          },
          {
            refused: refusedCalls.map(() => true),
            listed: true,
            roleRefused: [true, true],
            codedRefusals: refusedCalls.length + 1,
            ran: [LIST_SCHEDULED_TASKS_TOOL],
            asked: 0,
            questions: 0,
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("does not start an approved workflow from a read-only thread", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openIn(
        kit,
        pi,
        "thr_read_only_workflow",
        "read-only",
        "project"
      );

      yield* Ref.set(
        kit.workflow.launches,
        new Map([
          [
            threadId,
            {
              workflowId: WorkflowId.make("wf_read_only"),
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
        textTurn("not started"),
      ]);

      const entries = yield* runTurn(pi, threadId, "req_wf", "run it");

      assert.include(codemodeTexts(entries), READ_ONLY_REFUSAL);
      assert.deepStrictEqual(yield* Ref.get(kit.workflow.binds), []);
      assert.deepStrictEqual(yield* Ref.get(kit.workflow.nodeCalls), []);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "does not start a workflow its thread made read only while a crash cut its start short",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const first = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          first.pi,
          "thr_workflow_crash_read_only",
          "full-access",
          "project"
        );

        yield* Ref.set(
          kit.workflow.launches,
          new Map([
            [
              threadId,
              {
                workflowId: WorkflowId.make("wf_crash_read_only"),
                scriptHash: scriptHash(WORKFLOW),
                args: null,
                budgetTokens: Option.none(),
                sample: Option.none(),
              },
            ],
          ])
        );
        yield* kit.workflow.launchGate.close;
        kit.faux.setResponses([
          toolTurn([[CODEMODE_TOOL, { code: WORKFLOW }]]),
          textTurn("not started"),
        ]);
        yield* first.pi.submitTurn({
          threadId,
          requestId: request("req_workflow_crash"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("run it"),
          attachments: [],
        });
        yield* kit.workflow.launchAsked.await;

        const second = yield* kit.crashAndReopen;

        yield* setMode(kit, threadId, "read-only");
        yield* kit.workflow.launchGate.open;
        yield* second.pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            refused: codemodeTexts(
              yield* second.pi.readEntries(threadId)
            ).includes(READ_ONLY_REFUSAL),
            binds: yield* Ref.get(kit.workflow.binds),
            nodeCalls: yield* Ref.get(kit.workflow.nodeCalls),
          },
          { refused: true, binds: [], nodeCalls: [] }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a call accepted after its thread became read only, also across a reopen",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const first = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          first.pi,
          "thr_parked_then_read_only",
          "approval-required",
          "subagent"
        );
        const target = path.join(kit.dir, "parked.txt");

        kit.faux.setResponses([
          toolTurn([[WRITE_FILE, { path: "parked.txt", content: "p" }]]),
          textTurn("done"),
        ]);
        yield* first.pi.submitTurn({
          threadId,
          requestId: request("req_parked"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("write it"),
          attachments: [],
        });

        const asked = yield* Queue.take(kit.approvals.requests);
        const second = yield* kit.crashAndReopen;

        yield* setMode(kit, threadId, "read-only");
        yield* second.pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_parked"),
          signal: accepted,
        });
        yield* second.pi.waitForIdle(threadId);

        const [text = ""] = toolResultTexts(
          yield* second.pi.readEntries(threadId)
        );

        assert.include(text, READ_ONLY_REFUSAL);
        assert.isFalse(existsSync(target));
        assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a call the user allowed for the thread while it was read only, also once it was widened before the answer arrived, and remembers no allow",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          pi,
          "thr_allowed_while_read_only",
          "approval-required",
          "subagent"
        );
        const target = path.join(kit.dir, "allowed.txt");

        kit.faux.setResponses([
          toolTurn([[WRITE_FILE, { path: "allowed.txt", content: "a" }]]),
          textTurn("done"),
        ]);
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_allowed_while_read_only"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("write it"),
          attachments: [],
        });

        const asked = yield* Queue.take(kit.approvals.requests);

        yield* setMode(kit, threadId, "read-only");
        yield* setMode(kit, threadId, "approval-required");
        yield* pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_allowed_while_read_only"),
          signal: allowedWhileReadOnly,
        });
        yield* pi.waitForIdle(threadId);

        const [text = ""] = toolResultTexts(yield* pi.readEntries(threadId));

        assert.deepStrictEqual(
          {
            refused: text.includes(READ_ONLY_REFUSAL),
            written: existsSync(target),
            permissions: yield* permissionsIn(pi, threadId),
          },
          {
            refused: true,
            written: false,
            permissions: permissionsOf("approval-required"),
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps read only across a reopen mid-turn, a follow-up, a model switch, fresh context and a steer, and acts again once the user widens it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const first = yield* kit.current;
        const threadId = yield* openIn(
          kit,
          first.pi,
          "thr_kept_read_only",
          "read-only",
          "scratch"
        );
        const marker = (name: string) => path.join(kit.dir, name);
        const touch = (name: string) =>
          [BASH, { command: `echo x > ${marker(name)}` }] as const;

        kit.faux.setResponses([
          toolTurn([[ASK_USER_TOOL, { question: "Which branch?" }]]),
          toolTurn([touch("after-reopen")]),
          textTurn("first"),
        ]);
        yield* first.pi.submitTurn({
          threadId,
          requestId: request("req_mid_turn"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start"),
          attachments: [],
        });

        const question = yield* Queue.take(kit.approvals.questions);
        const second = yield* kit.crashAndReopen;
        const steered = yield* second.pi.steerAsBrain({
          threadId,
          requestId: request("req_steer"),
          text: "Change the file now.",
        });

        yield* second.pi.signalApproval({
          threadId,
          approvalId: question.approvalId,
          key: request("sig_question"),
          signal: answeredQuestion,
        });
        yield* second.pi.waitForIdle(threadId);

        kit.faux.setResponses([
          toolTurn([touch("follow-up")]),
          textTurn("second"),
        ]);
        yield* runTurn(second.pi, threadId, "req_follow_up", "again");

        yield* second.pi.setModel({
          threadId,
          lineage: Option.none(),
          model: Option.some(FAUX_MODEL),
        });
        yield* second.pi.resetAsBrain(threadId, request("req_fresh"));
        kit.faux.setResponses([toolTurn([touch("fresh")]), textTurn("third")]);
        yield* runTurn(second.pi, threadId, "req_fresh_turn", "fresh");

        const readOnlyAfter = yield* modeIn(second.pi, threadId);

        yield* setMode(kit, threadId, "full-access");
        kit.faux.setResponses([
          toolTurn([touch("widened")]),
          textTurn("fourth"),
        ]);
        yield* runTurn(second.pi, threadId, "req_widened", "now act");

        assert.deepStrictEqual(
          {
            readOnlyAfter,
            steered: Option.isSome(steered),
            refusedTouches: ["after-reopen", "follow-up", "fresh"].filter(
              (name) => existsSync(marker(name))
            ),
            widened: existsSync(marker("widened")),
            asked: yield* Queue.size(kit.approvals.requests),
          },
          {
            readOnlyAfter: "read-only",
            steered: true,
            refusedTouches: [],
            widened: true,
            asked: 0,
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "tells a read-only subagent what it may do in its system prompt until it is widened, and tells a project thread how to start an investigation",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const subagent = yield* openIn(
          kit,
          pi,
          "thr_read_only_prompt",
          "read-only",
          "subagent"
        );
        const project = yield* openIn(
          kit,
          pi,
          "thr_project_prompt",
          "full-access",
          "project"
        );
        const seen: Array<{
          readonly readOnly: string;
          readonly role: string;
        }> = [];

        kit.faux.setResponses([recordingSections(seen)]);
        yield* runTurn(pi, subagent, "req_prompt_read_only", "look");
        yield* setMode(kit, subagent, "approval-required");
        kit.faux.setResponses([recordingSections(seen)]);
        yield* runTurn(pi, subagent, "req_prompt_widened", "look again");
        kit.faux.setResponses([recordingSections(seen)]);
        yield* runTurn(pi, project, "req_prompt_project", "plan");

        const [readOnly, widened, projectThread] = seen;

        assert.deepStrictEqual(
          {
            readOnlyShown: readOnly?.readOnly.includes(
              "This thread is read only"
            ),
            readOnlyReports: readOnly?.readOnly.includes("`report`"),
            widenedShown: widened?.readOnly,
            projectInvestigation:
              projectThread?.role.includes('pass `"read-only"`'),
            projectReadOnly: projectThread?.readOnly,
          },
          {
            readOnlyShown: true,
            readOnlyReports: true,
            widenedShown: "",
            projectInvestigation: true,
            projectReadOnly: "",
          }
        );
      }).pipe(Effect.scoped)
  );

  it("reads a thread doc whose permissions do not decode as read only", () => {
    const kept = {
      threadId: "thr_kept",
      permissions: { mode: "full-access", allow: [] },
      role: "subagent",
      origin: null,
      projectTitle: null,
      interaction: "default",
      disabledSkills: [],
    };

    assert.deepStrictEqual(
      [
        bindingOf(migrateThreadDoc(kept, THREAD_DOC_VERSION)).permissions.mode,
        bindingOf(
          migrateThreadDoc(
            { ...kept, permissions: { mode: "anything", allow: [] } },
            THREAD_DOC_VERSION
          )
        ).permissions.mode,
        bindingOf({ ...kept, permissions: { mode: "sideways", allow: [] } })
          .permissions.mode,
        bindingOf(
          migrateThreadDoc(
            { ...kept, permissions: { mode: "read-only", allow: [] } },
            THREAD_DOC_VERSION
          )
        ).permissions.mode,
      ],
      ["full-access", "read-only", "read-only", "read-only"]
    );
  });
});
