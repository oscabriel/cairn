import { DateTime, Option } from "effect";

import {
  ApprovalRequested,
  RequestApproval,
} from "../src/aggregates/Approval.ts";
import {
  AutoWakeCounted,
  LaunchRequested,
  RequestLaunch,
  RunSettled,
  RunStarted,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import type { ForkPoint, LaunchSpec } from "../src/aggregates/Thread.ts";
import {
  ProposeWorkflow,
  WorkflowProposed,
} from "../src/aggregates/Workflow.ts";
import type { Actor } from "../src/Auth.ts";
import {
  AccountId,
  ApprovalId,
  BrainId,
  CriterionId,
  DeviceId,
  JudgeRunId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  WorkflowId,
} from "../src/Ids.ts";
import {
  addSpend,
  ModelSpec,
  NO_LIMIT_BUDGET,
  NOTHING_SPENT,
  ScriptHash,
} from "../src/Types.ts";
import type {
  ApprovalPayload,
  ApprovalRoute,
  Budget,
  CriterionSpec,
  DisplayText,
  PermissionMode,
  RunFailureClass,
  RunOutcome,
  SpendBasis,
  SpendReceipt,
  Spent,
  ThreadLineage,
  LocalWorkspace,
  Workspace,
  WorkflowEnvelope,
} from "../src/Types.ts";

export const STORY_START = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

export const CLOCK_START = DateTime.makeUnsafe(0);

export const P1 = ProjectId.make("p-1");
export const P2 = ProjectId.make("p-2");
export const SCRATCH = ProjectId.make("scratch");

export const T1 = ThreadId.make("t-1");
export const T2 = ThreadId.make("t-2");
export const T3 = ThreadId.make("t-3");
export const T4 = ThreadId.make("t-4");
export const CHILD = ThreadId.make("child-1");
export const CHILD2 = ThreadId.make("child-2");
export const GRANDCHILD = ThreadId.make("grandchild-1");

export const A1 = ApprovalId.make("a-1");
export const A2 = ApprovalId.make("a-2");
export const A3 = ApprovalId.make("a-3");

export const W1 = WorkflowId.make("w-1");
export const W2 = WorkflowId.make("w-2");

export const N1 = NodeId.make("n-1");
export const N2 = NodeId.make("n-2");
export const N3 = NodeId.make("n-3");

export const R1 = RunId.make("r-1");
export const R2 = RunId.make("r-2");

export const ACCOUNT = AccountId.make("acct-1");
export const DEVICE = DeviceId.make("d-1");
export const DEVICE2 = DeviceId.make("d-2");
export const SELF = BrainId.make("brain-self");
export const PEER = BrainId.make("brain-peer");

export const C1 = CriterionId.make("c-1");
export const C2 = CriterionId.make("c-2");
export const C3 = CriterionId.make("c-3");
export const J1 = JudgeRunId.make("j-1");
export const J2 = JudgeRunId.make("j-2");

export const SONNET = ModelSpec.make("anthropic/claude-sonnet");
export const HAIKU = ModelSpec.make("anthropic/claude-haiku");
export const OPUS = ModelSpec.make("anthropic/claude-opus");

export const HASH = ScriptHash.make("sha-1");
export const OTHER_HASH = ScriptHash.make("sha-2");

export const deviceActor: Actor = { _tag: "Device", deviceId: DEVICE };

export const peerActor: Actor = { _tag: "PeerBrain", brainId: PEER };

export const systemActor: Actor = { _tag: "System", name: "test" };

export const checkout: LocalWorkspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

export const scratchDir: LocalWorkspace = {
  _tag: "ScratchDir",
  path: Option.none(),
};

export const worktree: LocalWorkspace = {
  _tag: "GitWorktree",
  baseRef: "main",
  branch: Option.none(),
  path: Option.none(),
};

export const budgetOf = (
  maxListMicros: Option.Option<number>,
  maxTokens: Option.Option<number> = Option.none(),
  warnPercent = 80
): Budget => ({ maxListMicros, maxTokens, warnPercent });

export const launchSpec = (
  overrides: Partial<LaunchSpec> = {}
): LaunchSpec => ({
  title: Option.none(),
  model: Option.some(SONNET),
  workspace: checkout,
  modeCeiling: "full-access",
  permissions: { mode: "full-access", allow: [] },
  budget: NO_LIMIT_BUDGET,
  ...overrides,
});

export const subagentOf = (
  parentThreadId: ThreadId,
  rootThreadId: ThreadId = parentThreadId
): ThreadLineage => ({ parentThreadId, rootThreadId, relation: "subagent" });

export const requestLaunch = (
  threadId: ThreadId,
  projectId: ProjectId = P1,
  launch: LaunchSpec = launchSpec(),
  lineage: Option.Option<ThreadLineage> = Option.none()
): RequestLaunch =>
  new RequestLaunch({
    threadId,
    projectId,
    lineage,
    launch,
    initialPrompt: Option.none(),
    doneWhen: Option.none(),
  });

export const launchRequestedBy = (
  command: RequestLaunch,
  origin: Option.Option<BrainId> = Option.none(),
  forkFrom: Option.Option<ForkPoint> = Option.none(),
  workspace: Workspace = command.launch.workspace
): LaunchRequested =>
  new LaunchRequested({
    projectId: command.projectId,
    lineage: command.lineage,
    title: command.launch.title,
    model: command.launch.model,
    workspace,
    origin,
    modeCeiling: command.launch.modeCeiling,
    permissions: command.launch.permissions,
    budget: command.launch.budget,
    initialPrompt: command.initialPrompt,
    doneWhen: command.doneWhen,
    forkFrom,
  });

export const launchedHistory = (
  command: RequestLaunch,
  origin: Option.Option<BrainId> = Option.none()
): readonly [LaunchRequested, ThreadLaunched] => [
  launchRequestedBy(command, origin),
  new ThreadLaunched({ workspace: command.launch.workspace }),
];

export const receiptOf = (
  tokens: number,
  listMicros: number,
  basis: SpendBasis = "metered",
  unpricedTokens = 0
): SpendReceipt => ({
  model: Option.some(SONNET),
  basis,
  tokens,
  listMicros,
  unpricedTokens,
});

export const runStarted = (runId: RunId): RunStarted =>
  new RunStarted({ runId, at: STORY_START });

export const runSettled = (
  runId: RunId,
  outcome: RunOutcome,
  receipt: SpendReceipt = receiptOf(0, 0),
  spentBefore: Spent = NOTHING_SPENT,
  errorClass: Option.Option<RunFailureClass> = Option.none(),
  continuedBy: Option.Option<RunId> = Option.none()
): RunSettled =>
  new RunSettled({
    runId,
    at: STORY_START,
    outcome,
    errorClass,
    receipt,
    spentAfter: addSpend(spentBefore, receipt),
    continuedBy,
  });

export const autoWakeCounted = (
  count: number,
  startedAt: DateTime.Utc = CLOCK_START
): AutoWakeCounted => new AutoWakeCounted({ window: { startedAt, count } });

export const NO_SPEND: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export const launchFailed = (
  threadId: ThreadId,
  errorClass: RunFailureClass,
  errorDetail: Option.Option<DisplayText> = Option.none()
): RunSettled =>
  new RunSettled({
    runId: RunId.make(threadId),
    at: CLOCK_START,
    outcome: "failed",
    errorClass: Option.some(errorClass),
    errorDetail,
    receipt: NO_SPEND,
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

export const launchStoppedRun = (threadId: ThreadId): RunSettled =>
  new RunSettled({
    runId: RunId.make(threadId),
    at: CLOCK_START,
    outcome: "stopped",
    errorClass: Option.none(),
    receipt: NO_SPEND,
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

export const toolGate = (toolName = "bash"): ApprovalPayload => ({
  _tag: "tool_gate",
  toolName,
  summary: `run ${toolName}`,
});

export const brief = (
  overrides: Partial<{
    readonly model: Option.Option<ModelSpec>;
    readonly mode: PermissionMode;
    readonly budget: Budget;
    readonly workspace: LocalWorkspace;
  }> = {}
): ApprovalPayload => ({
  _tag: "subagent_brief",
  title: "Investigate",
  task: "Look into it",
  model: Option.none(),
  mode: "auto",
  budget: NO_LIMIT_BUDGET,
  workspace: worktree,
  ...overrides,
});

export const question = (text = "Which one?"): ApprovalPayload => ({
  _tag: "question",
  question: text,
  options: ["left", "right"],
  reasonFor: [],
  questions: Option.none(),
  blocking: true,
});

export const workflowLaunch = (
  workflowId: WorkflowId = W1,
  scriptHash: ScriptHash = HASH,
  budget: Budget = NO_LIMIT_BUDGET
): ApprovalPayload => ({
  _tag: "workflow_launch",
  workflowId,
  scriptHash,
  nodeCount: 2,
  budget,
  plan: Option.none(),
});

export const budgetRaise = (from: Budget, to: Budget): ApprovalPayload => ({
  _tag: "budget_raise",
  from,
  to,
  spent: NOTHING_SPENT,
});

export const userJudge: CriterionSpec["judge"] = { _tag: "user" };

export const criterion = (
  id: CriterionId,
  judge: CriterionSpec["judge"] = userJudge
): CriterionSpec => ({ id, text: `criterion ${id}`, judge });

export const modelJudge: CriterionSpec["judge"] = {
  _tag: "model",
  spec: Option.some(SONNET),
  rubric: "is it good",
};

export const commandJudge: CriterionSpec["judge"] = {
  _tag: "command",
  argv: ["pnpm", "test"],
  expectExit: 0,
  timeoutSec: 60,
};

export const goalCriteria = (
  criteria: readonly [CriterionSpec, ...Array<CriterionSpec>] = [
    criterion(C1),
    criterion(C2, modelJudge),
  ]
): ApprovalPayload => ({
  _tag: "goal_criteria",
  objective: "Ship it",
  criteria,
});

export interface Routing {
  readonly route: ApprovalRoute;
  readonly parentThreadId: Option.Option<ThreadId>;
  readonly rootThreadId: ThreadId;
}

export const userRoute = (rootThreadId: ThreadId): Routing => ({
  route: "user",
  parentThreadId: Option.none(),
  rootThreadId,
});

export const parentRoute = (
  parentThreadId: ThreadId,
  rootThreadId: ThreadId = parentThreadId
): Routing => ({
  route: "parent",
  parentThreadId: Option.some(parentThreadId),
  rootThreadId,
});

export const requestApproval = (
  approvalId: ApprovalId,
  threadId: ThreadId,
  payload: ApprovalPayload,
  routing: Routing = userRoute(threadId),
  origin: Option.Option<BrainId> = Option.none()
): RequestApproval =>
  new RequestApproval({ approvalId, threadId, ...routing, origin, payload });

export const approvalRequestedBy = (
  command: RequestApproval
): ApprovalRequested =>
  new ApprovalRequested({
    threadId: command.threadId,
    parentThreadId: command.parentThreadId,
    rootThreadId: command.rootThreadId,
    origin: command.origin,
    route: command.route,
    kind: command.payload._tag,
    payload: command.payload,
  });

export const envelopeOf = (
  overrides: Partial<WorkflowEnvelope> = {}
): WorkflowEnvelope => ({
  scriptHash: HASH,
  models: [
    { spec: SONNET, write: true },
    { spec: HAIKU, write: false },
  ],
  modes: ["auto"],
  maxNodes: 3,
  budget: budgetOf(Option.some(1000)),
  ...overrides,
});

export const proposeWorkflow = (
  workflowId: WorkflowId = W1,
  threadId: ThreadId = T1,
  envelope: WorkflowEnvelope = envelopeOf(),
  launchRunId: RunId = R1,
  approvalId: ApprovalId = A1,
  phases: ReadonlyArray<string> = ["Plan"],
  origin: Option.Option<BrainId> = Option.none()
): ProposeWorkflow =>
  new ProposeWorkflow({
    workflowId,
    threadId,
    origin,
    launchRunId,
    approvalId,
    name: "Refactor",
    description: "Split the module",
    envelope,
    callSites: [],
    phases,
  });

export const workflowProposedBy = (
  command: ProposeWorkflow
): WorkflowProposed =>
  new WorkflowProposed({
    threadId: command.threadId,
    origin: command.origin,
    launchRunId: command.launchRunId,
    approvalId: command.approvalId,
    name: command.name,
    description: command.description,
    envelope: command.envelope,
    callSites: command.callSites,
    phases: command.phases,
  });
