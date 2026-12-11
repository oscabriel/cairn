import type {
  WorkflowNode,
  WorkflowStatus,
} from "@cairn/domain/aggregates/Workflow";
import {
  ApprovalId,
  NodeId,
  RunId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import type { ApprovalSignal, ConversationSpec } from "@cairn/domain/Ports";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import {
  DisplayText,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import type { LaunchDecision, ThreadRole } from "@cairn/domain/Types";
import { workflowStep } from "@cairn/domain/views/WorkflowStepsView";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { AssistantMessage, FauxResponseStep } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option, Queue } from "effect";

import { scriptEndOf } from "../src/codemode/Codemode.ts";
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

const STATUS_THREAD = ThreadId.make("thr_status");

const nodeOf = (
  id: string,
  label: string,
  status: WorkflowNode["status"],
  child: Option.Option<string>
): WorkflowNode => ({
  nodeId: NodeId.make(id),
  phase: Option.some(Title.make("Look")),
  label: DisplayText.make(label),
  model: ModelSpec.make("faux/faux-1"),
  write: false,
  mode: "full-access",
  briefId: Option.none(),
  status,
  childThreadId: Option.map(child, (childId) => ThreadId.make(childId)),
  spent: { tokens: 100, listMicros: 0, unpricedTokens: 0 },
});

const stepOf = (
  workflowId: string,
  name: string,
  status: WorkflowStatus,
  nodes: ReadonlyArray<WorkflowNode>
): WorkflowStep =>
  workflowStep(WorkflowId.make(workflowId), {
    _tag: "Workflow",
    threadId: STATUS_THREAD,
    origin: Option.none(),
    launchRunId: RunId.make("run-1"),
    approvalId: ApprovalId.make(`approval-${workflowId}`),
    name: Title.make(name),
    description: DisplayText.make(`${name} the repository.`),
    args: Option.none(),
    envelope: {
      scriptHash: scriptHash(SCRIPT),
      models: [{ spec: ModelSpec.make("faux/faux-1"), write: false }],
      modes: ["full-access"],
      maxNodes: 3,
      budget: NO_LIMIT_BUDGET,
    },
    callSites: [],
    status,
    runOnOne: false,
    budget: NO_LIMIT_BUDGET,
    phases: [Title.make("Look")],
    nodes,
    spent: {
      tokens: nodes.length * 100,
      listMicros: 0,
      unpricedTokens: 0,
    },
    softLineCrossed: false,
    hardLineCrossed: false,
    decider: Option.none(),
    declineReason: Option.none(),
    proposedAt: DateTime.makeUnsafe(0),
    startedAt: Option.none(),
    endedAt: Option.none(),
  });

const STEPS: ReadonlyArray<WorkflowStep> = [
  stepOf("wf-t1", "Survey", "running", [
    nodeOf("wf-t1.n1", "North bed", "done", Option.some("wf-t1.c1")),
    nodeOf("wf-t1.n2", "South bed", "running", Option.some("wf-t1.c2")),
  ]),
  stepOf("wf-t9", "Tidy", "proposed", []),
];

const SURVEY_TEXT = [
  "wf-t1 Survey: running, 2 nodes (1 live), 200 tokens spent. Phases: Look (running).",
  "  - wf-t1.n1 North bed: done (thread wf-t1.c1)",
  "  - wf-t1.n2 South bed: running (thread wf-t1.c2)",
].join("\n");

const TIDY_TEXT =
  "wf-t9 Tidy: proposed, 0 nodes (0 live), 0 tokens spent. Phases: Look (pending).";

const statusResults = Effect.fnUntraced(function* (
  role: ThreadRole,
  steps: ReadonlyArray<WorkflowStep>,
  reply: AssistantMessage
) {
  const asked: Array<ThreadId> = [];
  const kit = yield* startKit({
    proposer: Layer.succeed(
      WorkflowProposer,
      WorkflowProposer.of({
        propose: () => Effect.void,
        status: (threadId) =>
          Effect.sync(() => {
            asked.push(threadId);

            return steps;
          }),
      })
    ),
  });
  const { pi } = yield* kit.current;

  yield* pi.createConversation(roleSpec(STATUS_THREAD, kit.dir, role));
  kit.faux.setResponses([reply, textTurn("Read.")]);
  yield* submit(pi, STATUS_THREAD, "req_status", "How are the workflows?");
  yield* pi.waitForIdle(STATUS_THREAD);

  return {
    asked,
    results: resultsOf(yield* pi.readEntries(STATUS_THREAD)),
  };
});

describe("workflow_status", () => {
  it.effect(
    "lists every workflow of the caller's thread with its phases and nodes",
    () =>
      Effect.gen(function* () {
        const seen = yield* statusResults(
          "project",
          STEPS,
          toolTurn([[WORKFLOW_STATUS_TOOL, {}]])
        );

        assert.deepStrictEqual(seen, {
          asked: [STATUS_THREAD],
          results: [
            {
              name: WORKFLOW_STATUS_TOOL,
              text: `${SURVEY_TEXT}\n\n${TIDY_TEXT}`,
              isError: false,
            },
          ],
        });
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "shows one workflow by its id, refuses an id the thread lacks, and says when there are none",
    () =>
      Effect.gen(function* () {
        const one = yield* statusResults(
          "scratch",
          STEPS,
          toolTurn([[WORKFLOW_STATUS_TOOL, { workflow_id: " wf-t9 " }]])
        );
        const unknown = yield* statusResults(
          "project",
          STEPS,
          toolTurn([[WORKFLOW_STATUS_TOOL, { workflow_id: "wf-t2" }]])
        );
        const none = yield* statusResults(
          "project",
          [],
          toolTurn([[WORKFLOW_STATUS_TOOL, {}]])
        );

        assert.deepStrictEqual(
          [one.results, unknown.results, none.results],
          [
            [{ name: WORKFLOW_STATUS_TOOL, text: TIDY_TEXT, isError: false }],
            [
              {
                name: WORKFLOW_STATUS_TOOL,
                text: "This thread has no workflow wf-t2. Call workflow_status without an id to list them.",
                isError: true,
              },
            ],
            [
              {
                name: WORKFLOW_STATUS_TOOL,
                text: "This thread has no workflows.",
                isError: false,
              },
            ],
          ]
        );
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );

  it.effect(
    "refuses a subagent's call from code mode without reading the workflows",
    () =>
      Effect.gen(function* () {
        const seen = yield* statusResults(
          "subagent",
          STEPS,
          toolTurn([
            [
              CODEMODE_TOOL,
              { code: `return await tools.${WORKFLOW_STATUS_TOOL}({});` },
            ],
          ])
        );

        assert.deepStrictEqual(seen.asked, []);
        assert.strictEqual(seen.results[0]?.name, CODEMODE_TOOL);
        assert.include(
          seen.results[0]?.text,
          DELEGATING_REFUSED_TEXT(WORKFLOW_STATUS_TOOL, "subagent")
        );
      }).pipe(Effect.scoped),
    PLAN_LIMIT
  );
});

const cutOff = (code: string) =>
  scriptEndOf({
    output: [],
    isError: true,
    diagnostics: [
      { severity: "warn", code: "truncated", message: "Output truncated" },
      { severity: "error", code, message: `Tool codemode ${code}` },
    ],
  });

describe("the end of a gated workflow script", () => {
  it("finishes a script that returned, fails one that threw, and stops one the harness cut off", () => {
    assert.deepStrictEqual(
      [
        scriptEndOf({ output: [{ type: "text", text: "{}" }] }),
        scriptEndOf({
          output: [{ type: "text", text: "Error: boom" }],
          isError: true,
        }),
        cutOff("aborted"),
        cutOff("interrupted"),
        cutOff("abandoned"),
        cutOff("restart_limit"),
      ],
      ["finished", "failed", "stopped", "stopped", "stopped", "stopped"]
    );
  });
});
