import type { ThreadId } from "@cairn/domain/Ids";
import { WorkflowId } from "@cairn/domain/Ids";
import type { ApprovalSignal, ConversationSpec } from "@cairn/domain/Ports";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { ModelSpec } from "@cairn/domain/Types";
import type { LaunchDecision, ThreadRole } from "@cairn/domain/Types";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { AssistantMessage, FauxResponseStep } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue } from "effect";

import { scriptHash } from "../src/codemode/Prelude.ts";
import {
  DECLINED_TEXT,
  GO_TEXT,
  NOT_A_WORKFLOW_TEXT,
  SENT_BACK_TEXT,
  WorkflowProposalRefused,
  WorkflowProposer,
} from "../src/codemode/WorkflowPlanTool.ts";
import type { WorkflowProposal } from "../src/codemode/WorkflowPlanTool.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { DELEGATING_REFUSED_TEXT } from "../src/tools/SubagentTools.ts";
import {
  permissionsOf,
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PLAN_LIMIT = testLimit(20_000);

const CODEMODE_TOOL = "codemode";

const SCRIPT = `export const meta = { name: "survey" };
const found = await agent("List the modules.", { label: "modules" });
return { found };`;

const PLAN = {
  name: "Survey",
  description: "Survey the repository in one node.",
  script: SCRIPT,
  models: [{ spec: "faux/faux-1", write: false }],
  max_nodes: 3,
  max_usd: 2.5,
};

interface Proposals {
  readonly seen: Queue.Queue<WorkflowProposal>;
  readonly layer: Layer.Layer<WorkflowProposer>;
}

const recordingProposer = (refusal: Option.Option<string> = Option.none()) =>
  Effect.map(Queue.unbounded<WorkflowProposal>(), (seen): Proposals => ({
    seen,
    layer: Layer.succeed(
      WorkflowProposer,
      WorkflowProposer.of({
        propose: (proposal) =>
          Option.match(refusal, {
            onNone: () => Effect.asVoid(Queue.offer(seen, proposal)),
            onSome: (message) =>
              Effect.fail(
                new WorkflowProposalRefused({
                  workflowId: proposal.workflowId,
                  reason: "no_live_run",
                  message,
                })
              ),
          }),
        status: () => Effect.succeed([]),
      })
    ),
  }));

const roleSpec = (
  threadId: ThreadId,
  dir: string,
  role: ThreadRole
): ConversationSpec => ({
  ...specOf(threadId, dir),
  role,
  permissions: permissionsOf("full-access"),
});

const launchAnswer = (
  decision: LaunchDecision,
  note: Option.Option<string>
): ApprovalSignal => ({
  _tag: "Answered",
  kind: "workflow_launch",
  answer: { _tag: "workflow_launch", decision, note, budget: Option.none() },
});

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

interface Result {
  readonly name: string;
  readonly text: string;
  readonly isError: boolean;
}

const resultsOf = (
  entries: ReadonlyArray<EntryRecord>
): ReadonlyArray<Result> =>
  entries
    .flatMap((entry) =>
      entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
    )
    .flatMap((message): ReadonlyArray<Result> =>
      message.role === "toolResult"
        ? [
            {
              name: message.toolName,
              text: message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("\n"),
              isError: message.isError,
            },
          ]
        : []
    );

const sleepingTools = (pi: PiHarness["Service"]) =>
  Effect.map(
    pi.inspect,
    (inspection) =>
      inspection.tasks.filter(
        (task) =>
          task.record.kind === ToolTask.definition.name &&
          task.record.state.status === "sleeping"
      ).length
  );

const offeredThen =
  (
    offered: Array<ReadonlyArray<string>>,
    reply: AssistantMessage
  ): FauxResponseStep =>
  (context) => {
    offered.push(getCurrentTools(context.messages).map((tool) => tool.name));

    return reply;
  };

const proposedAndAnswered = Effect.fnUntraced(function* (
  signal: ApprovalSignal
) {
  const proposals = yield* recordingProposer();
  const kit = yield* startKit({ proposer: proposals.layer });
  const { pi } = yield* kit.current;
  const threadId = thread("thr_plan_answered");
  const offered: Array<ReadonlyArray<string>> = [];

  yield* pi.createConversation(roleSpec(threadId, kit.dir, "project"));
  kit.faux.setResponses([
    offeredThen(offered, toolTurn([[WORKFLOW_PLAN_TOOL, PLAN]])),
    textTurn("Answered."),
  ]);
  yield* submit(pi, threadId, "req_plan", "Survey the repository.");

  const proposal = yield* Queue.take(proposals.seen);
  const parked = yield* sleepingTools(pi);
  const outcome = yield* pi.signalApproval({
    threadId,
    approvalId: proposal.approvalId,
    key: request("sig_plan"),
    signal,
  });

  yield* pi.waitForIdle(threadId);

  return {
    proposal,
    parked,
    outcome,
    offered: offered[0] ?? [],
    results: resultsOf(yield* pi.readEntries(threadId)),
    proposedAgain: yield* Queue.size(proposals.seen),
  };
});

describe("workflow_plan", () => {
  it.effect(
    "proposes a project thread's workflow once, waits for the launch card and returns Go",
    () =>
      Effect.gen(function* () {
        const seen = yield* proposedAndAnswered(
          launchAnswer("go", Option.none())
        );
        const task = seen.proposal.approvalId.replace("tool.t", "");

        assert.include(seen.offered, WORKFLOW_PLAN_TOOL);
        assert.include(seen.offered, WORKFLOW_STATUS_TOOL);
        assert.deepStrictEqual(
          {
            threadId: seen.proposal.threadId,
            workflowId: seen.proposal.workflowId,
            name: seen.proposal.name,
            scriptHash: seen.proposal.scriptHash,
            models: seen.proposal.models,
            maxNodes: seen.proposal.maxNodes,
            maxListMicros: seen.proposal.maxListMicros,
            maxTokens: seen.proposal.maxTokens,
          },
          {
            threadId: thread("thr_plan_answered"),
            workflowId: WorkflowId.make(`wf-t${task}`),
            name: "Survey",
            scriptHash: scriptHash(SCRIPT),
            models: [{ spec: ModelSpec.make("faux/faux-1"), write: false }],
            maxNodes: Option.some(3),
            maxListMicros: Option.some(2_500_000),
            maxTokens: Option.none(),
          }
        );
        assert.match(seen.proposal.approvalId, /^tool\.t\d+$/u);
        assert.strictEqual(seen.parked, 1);
        assert.strictEqual(seen.outcome, "delivered");
        assert.strictEqual(seen.proposedAgain, 0);
        assert.deepStrictEqual(seen.results, [
          {
            name: WORKFLOW_PLAN_TOOL,
            text: GO_TEXT(seen.proposal.workflowId, "Survey"),
            isError: false,
          },
        ]);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "returns the user's notes on Send back and their reason on Decline",
    () =>
      Effect.gen(function* () {
        const sentBack = yield* proposedAndAnswered(
          launchAnswer("send_back", Option.some("Split it by package."))
        );
        const declined = yield* proposedAndAnswered(
          launchAnswer("decline", Option.some("Not this week."))
        );

        assert.deepStrictEqual(
          [sentBack.results[0]?.text, declined.results[0]?.text],
          [
            SENT_BACK_TEXT("Survey", Option.some("Split it by package.")),
            DECLINED_TEXT("Survey", Option.some("Not this week.")),
          ]
        );
        assert.include(sentBack.results[0]?.text, "Split it by package.");
        assert.include(
          sentBack.results[0]?.text,
          "Propose a revised one with workflow_plan"
        );
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "refuses arguments that do not decode or a script without its meta, and proposes nothing",
    () =>
      Effect.gen(function* () {
        const proposals = yield* recordingProposer();
        const kit = yield* startKit({ proposer: proposals.layer });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_plan_decode");

        yield* pi.createConversation(roleSpec(threadId, kit.dir, "project"));
        kit.faux.setResponses([
          toolTurn([
            [WORKFLOW_PLAN_TOOL, { ...PLAN, max_nodes: 0 }],
            [WORKFLOW_PLAN_TOOL, { ...PLAN, name: "   " }],
            [WORKFLOW_PLAN_TOOL, { ...PLAN, models: [{ spec: "no spec" }] }],
            [WORKFLOW_PLAN_TOOL, { ...PLAN, script: "return 1;" }],
          ]),
          textTurn("Going on."),
        ]);
        yield* submit(pi, threadId, "req_decode", "Survey it.");
        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);
        const [cap = "", blank = "", spec = "", plain = ""] =
          toolResultTexts(entries);

        assert.deepStrictEqual(
          resultsOf(entries).map((found) => found.isError),
          [true, true, true, true]
        );
        assert.include(
          cap,
          `Validation failed for tool "${WORKFLOW_PLAN_TOOL}"`
        );
        assert.include(cap, "max_nodes");
        assert.isTrue(
          blank.startsWith(
            "The workflow_plan arguments do not match its parameters"
          )
        );
        assert.include(blank, '["name"]');
        assert.include(spec, "models.0.write");
        assert.strictEqual(plain, NOT_A_WORKFLOW_TEXT);
        assert.strictEqual(yield* Queue.size(proposals.seen), 0);
        assert.strictEqual(yield* sleepingTools(pi), 0);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "returns the brain's refusal and parks nothing",
    () =>
      Effect.gen(function* () {
        const proposals = yield* recordingProposer(
          Option.some("No run is live.")
        );
        const kit = yield* startKit({ proposer: proposals.layer });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_plan_refused");

        yield* pi.createConversation(roleSpec(threadId, kit.dir, "project"));
        kit.faux.setResponses([
          toolTurn([[WORKFLOW_PLAN_TOOL, PLAN]]),
          textTurn("Going on."),
        ]);
        yield* submit(pi, threadId, "req_refused", "Survey it.");
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(resultsOf(yield* pi.readEntries(threadId)), [
          {
            name: WORKFLOW_PLAN_TOOL,
            text: "No run is live. Nothing was proposed.",
            isError: true,
          },
        ]);
        assert.strictEqual(yield* sleepingTools(pi), 0);
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  for (const role of ["subagent", "workflow_node"] as const) {
    it.effect(
      `is not offered to a ${role}, and refuses its call from code mode without proposing`,
      () =>
        Effect.gen(function* () {
          const proposals = yield* recordingProposer();
          const kit = yield* startKit({ proposer: proposals.layer });
          const { pi } = yield* kit.current;
          const threadId = thread(`thr_plan_${role}`);
          const offered: Array<ReadonlyArray<string>> = [];

          yield* pi.createConversation(roleSpec(threadId, kit.dir, role));
          kit.faux.setResponses([
            offeredThen(
              offered,
              toolTurn([
                [
                  CODEMODE_TOOL,
                  {
                    code: `return await tools.${WORKFLOW_PLAN_TOOL}(${JSON.stringify(PLAN)});`,
                  },
                ],
              ])
            ),
            textTurn("Going on."),
          ]);
          yield* submit(pi, threadId, "req_role", "Plan a workflow.");
          yield* pi.waitForIdle(threadId);

          const [result] = resultsOf(yield* pi.readEntries(threadId));

          assert.notInclude(offered[0] ?? [], WORKFLOW_PLAN_TOOL);
          assert.notInclude(offered[0] ?? [], WORKFLOW_STATUS_TOOL);
          assert.strictEqual(result?.name, CODEMODE_TOOL);
          assert.include(
            result?.text,
            DELEGATING_REFUSED_TEXT(WORKFLOW_PLAN_TOOL, role)
          );
          assert.strictEqual(yield* Queue.size(proposals.seen), 0);
        }).pipe(Effect.scoped),
      PLAN_LIMIT
    );
  }
});
