import type { ThreadId } from "@cairn/domain/Ids";
import { WorkflowId } from "@cairn/domain/Ids";
import type { HarnessInspection } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Ref } from "effect";

import {
  GATE_MEMO,
  HASH_MISMATCH_TEXT,
  REWRITTEN_TEXT,
  UNAPPROVED_TEXT,
} from "../src/codemode/Codemode.ts";
import {
  isRewrittenWorkflow,
  PRELUDE_MARK,
  rewriteScript,
  scriptHash,
  workflowSourceOf,
} from "../src/codemode/Prelude.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import type { Kit } from "./PiTestKit.ts";
import {
  permissionsOf,
  request,
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  toolResultTexts,
  toolTurn,
  thread,
} from "./PiTestKit.ts";

const WORKFLOW = `export const meta = { name: "greet" };
phase("start");
const answer = await agent("say hi", { label: "greeter" });
log("got an answer");
return { answer, args };`;

const GATED_WORKFLOW = `export const meta = { name: "gated" };
const ok = await approve({ summary: "ship it?" });
return { ok };`;

const RESUMING_WORKFLOW = `export const meta = { name: "resuming" };
const ok = await approve({ summary: "go on?" });
const answer = await agent("after approval", { label: "after" });
return { ok, resumed: answer.node };`;

const WORKFLOW_ID = WorkflowId.make("wf_test");

const approve = (kit: Kit, threadId: ThreadId, source: string) =>
  Ref.update(
    kit.workflow.launches,
    (launches) =>
      new Map([
        ...launches,
        [
          threadId,
          {
            workflowId: WORKFLOW_ID,
            scriptHash: scriptHash(source),
            args: { target: "world" },
            budgetTokens: Option.none(),
            sample: Option.none(),
          },
        ],
      ])
  );

const codemodeTurn = (code: string) => toolTurn([["codemode", { code }]]);

const openThread = Effect.fnUntraced(function* (
  kit: Kit,
  pi: PiHarness["Service"],
  id: string
) {
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf("full-access"))
  );

  return threadId;
});

const scriptTask = (inspection: HarnessInspection) =>
  inspection.tasks
    .map((task) => task.record)
    .find(
      (record) =>
        record.kind === ToolTask.definition.name &&
        typeof record.input === "object" &&
        record.input !== null &&
        "kind" in record.input &&
        record.input.kind === "model"
    );

const agentCallsOf = (kit: Kit) =>
  Effect.map(
    Ref.get(kit.workflow.nodeCalls),
    (calls) => calls.filter((call) => call.name === "agent").length
  );

const crashWhileAgentRuns = Effect.fnUntraced(function* (kit: Kit) {
  const { pi } = yield* kit.current;
  const before = yield* agentCallsOf(kit);

  yield* settle(
    pi.inspect,
    (inspection) => scriptTask(inspection)?.state.status === "running"
  );
  yield* kit.crashAndReopen;

  const reopened = yield* kit.current;

  yield* settle(
    Effect.all([agentCallsOf(kit), reopened.pi.inspect]),
    ([calls, inspection]) =>
      calls > before || scriptTask(inspection) === undefined
  );

  return reopened;
});

describe("Codemode", () => {
  it("rewrites a workflow behind the prelude and keeps its hash", () => {
    const workflow = workflowSourceOf(WORKFLOW);

    assert.isTrue(Option.isSome(workflow));

    if (Option.isNone(workflow)) {
      return;
    }

    const rewritten = rewriteScript(workflow.value, {
      workflowId: WORKFLOW_ID,
      scriptHash: workflow.value.hash,
      args: null,
      budgetTokens: null,
      sample: null,
    });

    assert.match(workflow.value.hash, /^sha256-[0-9a-f]{64}$/u);
    assert.isTrue(isRewrittenWorkflow(rewritten));
    assert.include(rewritten, PRELUDE_MARK);
    assert.include(rewritten, 'await agent("say hi"');
    assert.isTrue(Option.isNone(workflowSourceOf("return 1;")));
  });

  it.effect("refuses a workflow with no approved launch", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openThread(kit, pi, "thr_unapproved");

      kit.faux.setResponses([codemodeTurn(WORKFLOW), textTurn("refused")]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "run it")
      );

      assert.include(texts.join("\n"), UNAPPROVED_TEXT);
      assert.strictEqual((yield* Ref.get(kit.workflow.nodeCalls)).length, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("refuses a workflow whose hash differs from the proposal", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openThread(kit, pi, "thr_mismatch");

      yield* approve(kit, threadId, `${WORKFLOW}\n`);
      kit.faux.setResponses([codemodeTurn(WORKFLOW), textTurn("refused")]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "run it")
      );

      assert.include(texts.join("\n"), HASH_MISMATCH_TEXT);
      assert.strictEqual((yield* Ref.get(kit.workflow.binds)).length, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("runs an approved workflow behind the prelude", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openThread(kit, pi, "thr_approved");

      yield* approve(kit, threadId, WORKFLOW);
      kit.faux.setResponses([codemodeTurn(WORKFLOW), textTurn("ran")]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "run it")
      );
      const calls = yield* Ref.get(kit.workflow.nodeCalls);

      assert.deepStrictEqual(
        [...new Set(calls.map((call) => call.name))].toSorted(),
        ["agent", "log", "phase", "workflow_begin"]
      );
      assert.isTrue(calls.every((call) => call.workflowId === WORKFLOW_ID));
      assert.isTrue(
        calls.every((call) => Option.contains(call.threadId, threadId))
      );
      assert.deepStrictEqual(yield* Ref.get(kit.workflow.binds), [WORKFLOW_ID]);
      assert.include(texts.join("\n"), '"node":"agent"');
      assert.include(texts.join("\n"), '"target":"world"');
    }).pipe(Effect.scoped)
  );

  it.effect("keeps node tools from callers the gate did not admit", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = yield* openThread(kit, pi, "thr_rogue");
      const rogue = `return await tools.agent({ workflowId: "wf_test", prompt: "sneak" });`;
      const forged = `const x = 1;\n});\n${PRELUDE_MARK}1;`;

      yield* approve(kit, threadId, WORKFLOW);
      kit.faux.setResponses([
        codemodeTurn(rogue),
        codemodeTurn(forged),
        textTurn("blocked"),
      ]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "sneak")
      );

      assert.include(texts[0], "refused");
      assert.include(texts[1], REWRITTEN_TEXT);
      assert.strictEqual((yield* Ref.get(kit.workflow.nodeCalls)).length, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("preserves a parked nested wait across repeated crashes", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const first = yield* kit.current;
      const threadId = yield* openThread(kit, first.pi, "thr_guarded");

      yield* approve(kit, threadId, GATED_WORKFLOW);
      kit.faux.setResponses([
        codemodeTurn(GATED_WORKFLOW),
        textTurn("shipped"),
      ]);
      yield* first.pi.submitTurn({
        threadId,
        requestId: request("req_1"),
        kind: "follow_up",
        inputKind: "user",
        text: Option.some("ship"),
        attachments: [],
      });

      const asked = yield* Queue.take(kit.approvals.requests);

      assert.strictEqual(asked.toolName, "approve");

      const crashes = 7;

      for (let crash = 0; crash < crashes; crash += 1) {
        const { pi } = yield* kit.current;

        yield* settle(
          pi.inspect,
          (inspection) => scriptTask(inspection)?.state.status === "running"
        );
        yield* kit.crashAndReopen;
      }

      const { pi } = yield* kit.current;
      const running = yield* settle(
        pi.inspect,
        (inspection) => scriptTask(inspection)?.state.status === "running"
      );
      const script = scriptTask(running);

      assert.isAtLeast(script?.restarts ?? 0, crashes);
      assert.isTrue(
        script !== undefined &&
          pi.guard.preserved.some((id) => Number(id) === Number(script.id))
      );
      assert.isDefined(script?.memos?.[GATE_MEMO]);

      yield* pi.signalApproval({
        threadId,
        approvalId: asked.approvalId,
        key: request("sig_ship"),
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

      const texts = toolResultTexts(yield* pi.readEntries(threadId));

      assert.include(texts.join("\n"), '"ok":true');
      assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "does not count crashes while parked against the resumed script",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const first = yield* kit.current;
        const threadId = yield* openThread(kit, first.pi, "thr_resumed");

        yield* approve(kit, threadId, RESUMING_WORKFLOW);
        yield* kit.workflow.agentGate.close;
        kit.faux.setResponses([
          codemodeTurn(RESUMING_WORKFLOW),
          textTurn("resumed"),
        ]);
        yield* first.pi.submitTurn({
          threadId,
          requestId: request("req_1"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("go"),
          attachments: [],
        });

        const asked = yield* Queue.take(kit.approvals.requests);

        for (let crash = 0; crash < 6; crash += 1) {
          const { pi } = yield* kit.current;

          yield* settle(
            pi.inspect,
            (inspection) => scriptTask(inspection)?.state.status === "running"
          );
          yield* kit.crashAndReopen;
        }

        const parked = yield* kit.current;
        const before = yield* agentCallsOf(kit);

        assert.isAtLeast(
          scriptTask(yield* parked.pi.inspect)?.restarts ?? 0,
          6
        );

        yield* parked.pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_go"),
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
        yield* settle(agentCallsOf(kit), (calls) => calls > before);

        const reopened = yield* crashWhileAgentRuns(kit);
        const script = scriptTask(yield* reopened.pi.inspect);

        assert.isDefined(script);
        assert.deepStrictEqual(reopened.pi.guard.ended, []);

        yield* kit.workflow.agentGate.open;
        yield* reopened.pi.waitForIdle(threadId);

        const texts = toolResultTexts(yield* reopened.pi.readEntries(threadId));

        assert.include(texts.join("\n"), '"ok":true');
        assert.include(texts.join("\n"), '"resumed":"agent"');
      }).pipe(Effect.scoped)
  );

  it.effect("still ends a script that crashes five times unparked", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const first = yield* kit.current;
      const threadId = yield* openThread(kit, first.pi, "thr_crashing");

      yield* approve(kit, threadId, WORKFLOW);
      yield* kit.workflow.agentGate.close;
      kit.faux.setResponses([codemodeTurn(WORKFLOW), textTurn("ended")]);
      yield* first.pi.submitTurn({
        threadId,
        requestId: request("req_1"),
        kind: "follow_up",
        inputKind: "user",
        text: Option.some("run"),
        attachments: [],
      });
      yield* settle(agentCallsOf(kit), (calls) => calls > 0);

      const scriptId = scriptTask(yield* first.pi.inspect)?.id;

      assert.isDefined(scriptId);

      for (let crash = 0; crash < 5; crash += 1) {
        yield* crashWhileAgentRuns(kit);
      }

      const { pi } = yield* kit.current;

      assert.isTrue(
        pi.guard.ended.some((id) => Number(id) === Number(scriptId))
      );

      yield* kit.workflow.agentGate.open;
      yield* pi.waitForIdle(threadId);

      assert.isUndefined(scriptTask(yield* pi.inspect));
      assert.notInclude(
        toolResultTexts(yield* pi.readEntries(threadId)).join("\n"),
        '"node":"agent"'
      );
    }).pipe(Effect.scoped)
  );

  it.effect(
    "loses the parked wait to the restart limit without the guard",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ guardLimit: Option.none() });
        const first = yield* kit.current;
        const threadId = yield* openThread(kit, first.pi, "thr_unguarded");

        yield* approve(kit, threadId, GATED_WORKFLOW);
        kit.faux.setResponses([
          codemodeTurn(GATED_WORKFLOW),
          textTurn("gave up"),
        ]);
        yield* first.pi.submitTurn({
          threadId,
          requestId: request("req_1"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("ship"),
          attachments: [],
        });
        yield* Queue.take(kit.approvals.requests);

        for (let crash = 0; crash < 7; crash += 1) {
          const { pi } = yield* kit.current;
          const inspection = yield* settle(pi.inspect, (found) => {
            const status = scriptTask(found)?.state.status;

            return status === "running" || status === undefined;
          });

          if (scriptTask(inspection) === undefined) {
            break;
          }

          yield* kit.crashAndReopen;
        }

        const { pi } = yield* kit.current;

        yield* pi.waitForIdle(threadId);

        const texts = toolResultTexts(yield* pi.readEntries(threadId));

        assert.isUndefined(scriptTask(yield* pi.inspect));
        assert.notInclude(texts.join("\n"), '"ok":true');
        assert.strictEqual(texts.length, 1);
      }).pipe(Effect.scoped)
  );
});
