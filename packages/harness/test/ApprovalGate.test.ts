import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { ApprovalId } from "@cairn/domain/Ids";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import type { HarnessInspection } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Stream } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import { piTaskId } from "../src/pi/PiIds.ts";
import {
  approvalIdOf,
  CANCELLED_TEXT,
  CUT_OFF_TEXT,
  DECLINED_TEXT,
  signalValueOf,
} from "../src/tools/ApprovalGate.ts";
import { BASH, WRITE_FILE } from "../src/tools/CodingTools.ts";
import {
  permissionsOf,
  request,
  runTurn,
  specOf,
  startKit,
  textTurn,
  toolResultTexts,
  toolTurn,
  thread,
} from "./PiTestKit.ts";

const answered = (
  decision: "accept_once" | "accept_for_thread" | "decline"
): ApprovalSignal => ({
  _tag: "Answered",
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision,
    note: Option.none(),
    refusedReadOnly: false,
  },
});

const questionAnswer = (
  decision: "answer" | "decline",
  text: string
): ApprovalSignal => ({
  _tag: "Answered",
  kind: "question",
  answer: {
    _tag: "question",
    decision,
    text,
    reason: Option.none(),
    answers: Option.none(),
  },
});

const signalFor = (signal: ApprovalSignal) =>
  signalValueOf({
    threadId: thread("thr_question"),
    approvalId: ApprovalId.make("tool.t3"),
    key: request("sig_question"),
    signal,
  });

const toolTasks = (inspection: HarnessInspection) =>
  inspection.tasks
    .map((task) => task.record)
    .filter((record) => record.kind === ToolTask.definition.name);

const submit = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string
) =>
  pi.submitTurn({
    threadId,
    requestId: request(requestId),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

const finish = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId
) {
  yield* pi.waitForIdle(threadId);

  return yield* pi.readEntries(threadId);
});

describe("ApprovalGate", () => {
  it.effect("parks a gated call natively and runs it once on accept", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_once");
      const target = path.join(kit.dir, "once.txt");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "once.txt", content: "one" }]]),
        textTurn("written"),
      ]);
      yield* submit(pi, threadId, "req_1", "write it");

      const asked = yield* Queue.take(kit.approvals.requests);
      const parked = toolTasks(yield* pi.inspect).find(
        (record) => Number(record.id) === asked.taskId
      );

      assert.strictEqual(asked.toolName, WRITE_FILE);
      assert.strictEqual(asked.action, "edit");
      assert.strictEqual(
        asked.approvalId,
        approvalIdOf(Option.getOrThrow(piTaskId(asked.taskId)))
      );
      assert.strictEqual(parked?.state.status, "sleeping");
      assert.strictEqual(parked?.restarts ?? 0, 0);
      assert.isFalse(existsSync(target));

      const outcome = yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_1"),
        signal: answered("accept_once"),
      });
      const duplicate = yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_1"),
        signal: answered("accept_once"),
      });
      const entries = yield* finish(pi, threadId);

      assert.strictEqual(outcome, "delivered");
      assert.include(["duplicate", "closed"], duplicate);
      assert.strictEqual(readFileSync(target, "utf-8"), "one");
      assert.strictEqual(toolResultTexts(entries).length, 1);
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
    }).pipe(Effect.scoped)
  );

  it.effect("remembers accept_for_thread for later calls of the tool", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_thread");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "a.txt", content: "a" }]]),
        textTurn("first"),
        toolTurn([[WRITE_FILE, { path: "b.txt", content: "b" }]]),
        textTurn("second"),
      ]);
      yield* submit(pi, threadId, "req_1", "write a");

      const asked = yield* Queue.take(kit.approvals.requests);

      yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_thread"),
        signal: answered("accept_for_thread"),
      });
      yield* finish(pi, threadId);
      yield* runTurn(pi, threadId, "req_2", "write b");

      assert.strictEqual(
        readFileSync(path.join(kit.dir, "a.txt"), "utf-8"),
        "a"
      );
      assert.strictEqual(
        readFileSync(path.join(kit.dir, "b.txt"), "utf-8"),
        "b"
      );
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
    }).pipe(Effect.scoped)
  );

  it.effect("runs a call parked at beforeTool once after a reopen", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const first = yield* kit.current;
      const threadId = thread("thr_gate_reopen");
      const target = path.join(kit.dir, "reopened.txt");

      yield* first.pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "reopened.txt", content: "once" }]]),
        textTurn("written"),
      ]);
      yield* submit(first.pi, threadId, "req_1", "write it");

      const asked = yield* Queue.take(kit.approvals.requests);
      const second = yield* kit.crashAndReopen;
      const parked = toolTasks(yield* second.pi.inspect).find(
        (record) => Number(record.id) === asked.taskId
      );

      assert.strictEqual(parked?.state.status, "sleeping");
      assert.isFalse(existsSync(target));
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);

      const outcome = yield* second.pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_reopen"),
        signal: answered("accept_once"),
      });
      const entries = yield* finish(second.pi, threadId);

      assert.strictEqual(outcome, "delivered");
      assert.strictEqual(readFileSync(target, "utf-8"), "once");
      assert.deepStrictEqual(
        toolResultTexts(entries).filter((text) => text.includes("Wrote")),
        ["Wrote 4 bytes to reopened.txt."]
      );
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
    }).pipe(Effect.scoped)
  );

  it.effect("does not remember accept_for_thread for a closed call", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_closed");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "a.txt", content: "a" }]]),
        textTurn("stopped"),
        toolTurn([[WRITE_FILE, { path: "b.txt", content: "b" }]]),
        textTurn("asked again"),
      ]);
      yield* submit(pi, threadId, "req_1", "write a");

      const asked = yield* Queue.take(kit.approvals.requests);

      yield* pi.abortTask(Option.getOrThrow(piTaskId(asked.taskId)));
      yield* finish(pi, threadId);

      const late = yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_closed"),
        signal: answered("accept_for_thread"),
      });

      assert.notStrictEqual(late, "delivered");
      assert.notStrictEqual(late, "duplicate");

      yield* submit(pi, threadId, "req_2", "write b");

      const again = yield* Queue.take(kit.approvals.requests);

      assert.strictEqual(again.toolName, WRITE_FILE);
      assert.isFalse(existsSync(path.join(kit.dir, "b.txt")));
    }).pipe(Effect.scoped)
  );

  it.effect("declines without running the tool", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_decline");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "no.txt", content: "no" }]]),
        textTurn("ok, not writing"),
      ]);
      yield* submit(pi, threadId, "req_1", "write it");

      const asked = yield* Queue.take(kit.approvals.requests);

      yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_decline"),
        signal: answered("decline"),
      });

      const entries = yield* finish(pi, threadId);

      assert.isFalse(existsSync(path.join(kit.dir, "no.txt")));
      assert.include(
        toolResultTexts(entries).join("\n"),
        DECLINED_TEXT(asked.summary)
      );
    }).pipe(Effect.scoped)
  );

  it("carries a question's answer or decline, with its text as the note", () => {
    assert.deepStrictEqual(
      signalFor(questionAnswer("answer", "Use main.")),
      Option.some({ decision: "answer" as const, note: "Use main." })
    );
    assert.deepStrictEqual(
      signalFor(questionAnswer("decline", "")),
      Option.some({ decision: "decline" as const, note: null })
    );
    assert.deepStrictEqual(
      signalFor({
        _tag: "Answered",
        kind: "subagent_brief",
        answer: {
          _tag: "subagent_brief",
          decision: "decline",
          note: Option.none(),
          budget: Option.none(),
        },
      }),
      Option.none()
    );
  });

  it.effect("keeps a gated call shut when a question's answer reaches it", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_question");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "asked.txt", content: "no" }]]),
        textTurn("ok, not writing"),
      ]);
      yield* submit(pi, threadId, "req_1", "write it");

      const asked = yield* Queue.take(kit.approvals.requests);
      const outcome = yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_question"),
        signal: {
          _tag: "Answered",
          kind: "question",
          answer: {
            _tag: "question",
            decision: "answer",
            text: "yes",
            reason: Option.none(),
            answers: Option.none(),
          },
        },
      });
      const entries = yield* finish(pi, threadId);

      assert.strictEqual(outcome, "delivered");
      assert.isFalse(existsSync(path.join(kit.dir, "asked.txt")));
      assert.include(
        toolResultTexts(entries).join("\n"),
        CANCELLED_TEXT(asked.summary)
      );
    }).pipe(Effect.scoped)
  );

  it.effect("lets full-access and auto-accept-edits run without asking", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const full = thread("thr_gate_full");
      const edits = thread("thr_gate_edits");

      yield* pi.createConversation(
        specOf(full, kit.dir, permissionsOf("full-access"), "subagent")
      );
      yield* pi.createConversation(
        specOf(edits, kit.dir, permissionsOf("auto-accept-edits"), "subagent")
      );
      kit.faux.setResponses([
        toolTurn([[BASH, { command: "echo full > full.txt" }]]),
        textTurn("ran"),
        toolTurn([[WRITE_FILE, { path: "edit.txt", content: "edit" }]]),
        textTurn("wrote"),
      ]);
      yield* runTurn(pi, full, "req_full", "run it");
      yield* runTurn(pi, edits, "req_edit", "write it");

      assert.strictEqual(
        readFileSync(path.join(kit.dir, "full.txt"), "utf-8"),
        "full\n"
      );
      assert.strictEqual(
        readFileSync(path.join(kit.dir, "edit.txt"), "utf-8"),
        "edit"
      );
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
    }).pipe(Effect.scoped)
  );

  it.effect("still asks before execute under auto-accept-edits", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_exec");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("auto-accept-edits"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[BASH, { command: "echo hi" }]]),
        textTurn("asked"),
      ]);
      yield* submit(pi, threadId, "req_1", "run it");

      const asked = yield* Queue.take(kit.approvals.requests);

      assert.strictEqual(asked.toolName, BASH);
      assert.strictEqual(asked.action, "execute");

      yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_exec"),
        signal: { _tag: "Expired" },
      });
      yield* finish(pi, threadId);
    }).pipe(Effect.scoped)
  );

  it.effect("does not run an effect again after a crash cut it off", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const first = yield* kit.current;
      const threadId = thread("thr_gate_crash");
      const conversationId = yield* first.pi.createConversation(
        specOf(threadId, kit.dir, permissionsOf("full-access"), "subagent")
      );
      const output = yield* first.hub.subscribe(conversationId);

      kit.faux.setResponses([
        toolTurn([
          [BASH, { command: "echo started; echo x >> runs.txt; sleep 30" }],
        ]),
        textTurn("recovered"),
      ]);
      yield* submit(first.pi, threadId, "req_1", "run it");
      yield* Stream.runHead(output);

      const second = yield* kit.crashAndReopen;
      const entries = yield* finish(second.pi, threadId);

      assert.strictEqual(
        readFileSync(path.join(kit.dir, "runs.txt"), "utf-8"),
        "x\n"
      );
      assert.include(toolResultTexts(entries).join("\n"), CUT_OFF_TEXT(BASH));
    }).pipe(Effect.scoped)
  );

  it.effect("cancels a parked call when its task is aborted", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_gate_abort");

      yield* pi.createConversation(
        specOf(
          threadId,
          kit.dir,
          permissionsOf("approval-required"),
          "subagent"
        )
      );
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "never.txt", content: "x" }]]),
        textTurn("stopped"),
      ]);
      yield* submit(pi, threadId, "req_1", "write it");

      const asked = yield* Queue.take(kit.approvals.requests);
      const marked = yield* pi.abortTask(
        Option.getOrThrow(piTaskId(asked.taskId))
      );

      yield* finish(pi, threadId);

      const late = yield* pi.signalApproval({
        threadId,
        approvalId: ApprovalId.make(asked.approvalId),
        key: request("sig_late"),
        signal: answered("accept_once"),
      });
      const record = toolTasks(yield* pi.inspect).find(
        (task) => Number(task.id) === asked.taskId
      );

      assert.strictEqual(marked, "marked");
      assert.notStrictEqual(late, "delivered");
      assert.isTrue(record === undefined || record.state.status === "terminal");
      assert.isFalse(existsSync(path.join(kit.dir, "never.txt")));
    }).pipe(Effect.scoped)
  );
});
