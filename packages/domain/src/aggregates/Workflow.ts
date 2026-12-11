import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandThreadFrom } from "../CommandAccess.ts";
import { ApprovalId, NodeId, RunId, ThreadId, WorkflowId } from "../Ids.ts";
import {
  addSpend,
  Budget,
  budgetLineReached,
  BudgetLine,
  CallSite,
  Decider,
  DisplayText,
  isModeWithin,
  isNodeStatusFinal,
  ModelSpec,
  NodeStatus,
  NOTHING_SPENT,
  OptionFromAbsentOrNull,
  PeerOrigin,
  PermissionMode,
  ScriptHash,
  SpendReceipt,
  Spent,
  Title,
  WorkflowEnvelope,
} from "../Types.ts";

export const WorkflowStatus = Schema.Literals([
  "proposed",
  "approved",
  "running",
  "finished",
  "failed",
  "stopped",
  "declined",
]);

export type WorkflowStatus = typeof WorkflowStatus.Type;

export const WorkflowDeclineReason = Schema.Literals([
  "user_declined",
  "sent_back",
  "run_stopped",
]);

export type WorkflowDeclineReason = typeof WorkflowDeclineReason.Type;

export const WorkflowEnd = Schema.Literals(["finished", "failed", "stopped"]);

export type WorkflowEnd = typeof WorkflowEnd.Type;

export const WorkflowPartialReason = Schema.Literals([
  "budget_spent",
  "stopped",
  "script_error",
  "replay_diverged",
]);

export type WorkflowPartialReason = typeof WorkflowPartialReason.Type;

export const NodeReport = Schema.Literals([
  "running",
  "held",
  "unknown",
  "done",
  "failed",
  "stopped",
  "refused",
]);

export const WorkflowTransition = Schema.Literals([
  "approve",
  "decline",
  "begin",
  "add_phase",
  "reserve_node",
  "finish",
  "stop",
]);

export type WorkflowTransition = typeof WorkflowTransition.Type;

export const EnvelopeExceededReason = Schema.Literals([
  "node_cap",
  "model",
  "write",
  "mode",
  "script_hash",
]);

export type EnvelopeExceededReason = typeof EnvelopeExceededReason.Type;

const absentArgs = OptionFromAbsentOrNull(Schema.Json);

const argsByDefault = absentArgs.pipe(
  Schema.withConstructorDefault(Effect.succeedNone)
);

export const WorkflowNode = Schema.Struct({
  nodeId: NodeId,
  phase: Schema.OptionFromNullOr(Title),
  label: DisplayText,
  model: ModelSpec,
  write: Schema.Boolean,
  mode: PermissionMode,
  briefId: Schema.OptionFromNullOr(ApprovalId),
  status: NodeStatus,
  childThreadId: Schema.OptionFromNullOr(ThreadId),
  spent: Spent,
});

export type WorkflowNode = typeof WorkflowNode.Type;

export const WorkflowRecord = Schema.TaggedStruct("Workflow", {
  threadId: ThreadId,
  origin: PeerOrigin,
  launchRunId: RunId,
  approvalId: ApprovalId,
  name: Title,
  description: DisplayText,
  args: absentArgs,
  envelope: WorkflowEnvelope,
  callSites: Schema.Array(CallSite),
  status: WorkflowStatus,
  runOnOne: Schema.Boolean,
  budget: Budget,
  phases: Schema.Array(Title),
  nodes: Schema.Array(WorkflowNode),
  spent: Spent,
  softLineCrossed: Schema.Boolean,
  hardLineCrossed: Schema.Boolean,
  decider: Schema.OptionFromNullOr(Decider),
  declineReason: Schema.OptionFromNullOr(WorkflowDeclineReason),
  proposedAt: Schema.DateTimeUtc,
  startedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  endedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type WorkflowRecord = typeof WorkflowRecord.Type;

export const WorkflowState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  WorkflowRecord,
]);

export type WorkflowState = typeof WorkflowState.Type;

export class WorkflowProposed extends Domain.Event("WorkflowProposed", {
  threadId: ThreadId,
  origin: PeerOrigin,
  launchRunId: RunId,
  approvalId: ApprovalId,
  name: Title,
  description: DisplayText,
  args: argsByDefault,
  envelope: WorkflowEnvelope,
  callSites: Schema.Array(CallSite),
  phases: Schema.Array(Title),
}) {}

export class WorkflowApproved extends Domain.Event("WorkflowApproved", {
  budget: Budget,
  runOnOne: Schema.Boolean,
  decider: Decider,
}) {}

export class WorkflowDeclined extends Domain.Event("WorkflowDeclined", {
  reason: WorkflowDeclineReason,
}) {}

export class WorkflowStarted extends Domain.Event("WorkflowStarted", {
  runId: RunId,
}) {}

export class LaunchCarried extends Domain.Event("LaunchCarried", {
  runId: RunId,
}) {}

export class PhaseAdded extends Domain.Event("PhaseAdded", {
  title: Title,
}) {}

export class NodeReserved extends Domain.Event("NodeReserved", {
  nodeId: NodeId,
  phase: Schema.OptionFromNullOr(Title),
  label: DisplayText,
  model: ModelSpec,
  write: Schema.Boolean,
  mode: PermissionMode,
  briefId: Schema.OptionFromNullOr(ApprovalId),
}) {}

export class NodeSettled extends Domain.Event("NodeSettled", {
  nodeId: NodeId,
  status: NodeReport,
  childThreadId: Schema.OptionFromNullOr(ThreadId),
}) {}

export class SpendRecorded extends Domain.Event("SpendRecorded", {
  nodeId: NodeId,
  receipt: SpendReceipt,
  nodeSpentAfter: Spent,
  spentAfter: Spent,
}) {}

export class BudgetThresholdCrossed extends Domain.Event(
  "BudgetThresholdCrossed",
  {
    threadId: ThreadId,
    line: BudgetLine,
    budget: Budget,
    spent: Spent,
  }
) {}

export class NodeStopped extends Domain.Event("NodeStopped", {
  nodeId: NodeId,
}) {}

export class WorkflowFinished extends Domain.Event("WorkflowFinished", {
  status: WorkflowEnd,
  partialReason: Schema.OptionFromNullOr(WorkflowPartialReason),
}) {}

export class WorkflowStopped extends Domain.Event("WorkflowStopped", {
  threadId: ThreadId,
  approvalId: ApprovalId,
  started: Schema.Boolean,
}) {}

export class WorkflowExists extends Domain.Rejection(
  "WorkflowExists",
  { workflowId: WorkflowId },
  { httpApiStatus: 409 }
) {}

export class WorkflowNotFound extends Domain.Rejection(
  "WorkflowNotFound",
  { workflowId: WorkflowId },
  { httpApiStatus: 404 }
) {}

export class EnvelopeExceeded extends Domain.Rejection(
  "EnvelopeExceeded",
  { workflowId: WorkflowId, reason: EnvelopeExceededReason },
  { httpApiStatus: 409 }
) {}

export class BudgetSpent extends Domain.Rejection(
  "BudgetSpent",
  { workflowId: WorkflowId, budget: Budget, spent: Spent },
  { httpApiStatus: 409 }
) {}

export class RunAlreadyEnded extends Domain.Rejection(
  "RunAlreadyEnded",
  { workflowId: WorkflowId, launchRunId: RunId },
  { httpApiStatus: 409 }
) {}

export class InvalidWorkflowTransition extends Domain.Rejection(
  "InvalidWorkflowTransition",
  {
    workflowId: WorkflowId,
    status: WorkflowStatus,
    transition: WorkflowTransition,
  },
  { httpApiStatus: 409 }
) {}

export class NodeNotFound extends Domain.Rejection(
  "NodeNotFound",
  { workflowId: WorkflowId, nodeId: NodeId },
  { httpApiStatus: 404 }
) {}

export class ProposeWorkflow extends Domain.Command("ProposeWorkflow", {
  input: {
    workflowId: WorkflowId,
    threadId: ThreadId,
    origin: PeerOrigin,
    launchRunId: RunId,
    approvalId: ApprovalId,
    name: Title,
    description: DisplayText,
    args: argsByDefault,
    envelope: WorkflowEnvelope,
    callSites: Schema.Array(CallSite),
    phases: Schema.Array(Title),
  },
  events: [WorkflowProposed],
  rejects: [WorkflowExists],
}) {}

export class ApproveWorkflow extends Domain.Command("ApproveWorkflow", {
  input: {
    workflowId: WorkflowId,
    budget: Schema.OptionFromNullOr(Budget),
    runOnOne: Schema.Boolean,
    decider: Decider,
  },
  events: [WorkflowApproved],
  rejects: [WorkflowNotFound, InvalidWorkflowTransition],
}) {}

export class DeclineWorkflow extends Domain.Command("DeclineWorkflow", {
  input: { workflowId: WorkflowId, reason: WorkflowDeclineReason },
  events: [WorkflowDeclined],
  rejects: [WorkflowNotFound, InvalidWorkflowTransition],
}) {}

export class BeginWorkflow extends Domain.Command("BeginWorkflow", {
  input: { workflowId: WorkflowId, runId: RunId, scriptHash: ScriptHash },
  events: [WorkflowStarted],
  rejects: [
    WorkflowNotFound,
    InvalidWorkflowTransition,
    RunAlreadyEnded,
    EnvelopeExceeded,
  ],
}) {}

export class CarryLaunch extends Domain.Command("CarryLaunch", {
  input: { workflowId: WorkflowId, from: RunId, to: RunId },
  events: [LaunchCarried],
  rejects: [WorkflowNotFound],
}) {}

export class AddPhase extends Domain.Command("AddPhase", {
  input: { workflowId: WorkflowId, title: Title },
  events: [PhaseAdded],
  rejects: [WorkflowNotFound, InvalidWorkflowTransition],
}) {}

export class ReserveNode extends Domain.Command("ReserveNode", {
  input: {
    workflowId: WorkflowId,
    nodeId: NodeId,
    phase: Schema.OptionFromNullOr(Title),
    label: DisplayText,
    model: ModelSpec,
    write: Schema.Boolean,
    mode: PermissionMode,
    briefId: Schema.OptionFromNullOr(ApprovalId),
  },
  events: [PhaseAdded, NodeReserved],
  rejects: [
    WorkflowNotFound,
    InvalidWorkflowTransition,
    EnvelopeExceeded,
    BudgetSpent,
  ],
}) {}

export class SettleNode extends Domain.Command("SettleNode", {
  input: {
    workflowId: WorkflowId,
    nodeId: NodeId,
    status: NodeReport,
    childThreadId: Schema.OptionFromNullOr(ThreadId),
  },
  events: [NodeSettled],
  rejects: [WorkflowNotFound, NodeNotFound],
}) {}

export class RecordSpend extends Domain.Command("RecordSpend", {
  input: { workflowId: WorkflowId, nodeId: NodeId, receipt: SpendReceipt },
  events: [SpendRecorded, BudgetThresholdCrossed],
  rejects: [WorkflowNotFound, NodeNotFound],
}) {}

export class StopNode extends Domain.Command("StopNode", {
  middleware: [AuthMiddleware],
  input: { workflowId: WorkflowId, nodeId: NodeId },
  events: [NodeStopped],
  rejects: [WorkflowNotFound, NodeNotFound, Forbidden],
}) {}

export class StopWorkflow extends Domain.Command("StopWorkflow", {
  middleware: [AuthMiddleware],
  input: { workflowId: WorkflowId },
  events: [WorkflowStopped],
  rejects: [WorkflowNotFound, InvalidWorkflowTransition, Forbidden],
}) {}

export class FinishWorkflow extends Domain.Command("FinishWorkflow", {
  input: {
    workflowId: WorkflowId,
    status: WorkflowEnd,
    partialReason: Schema.OptionFromNullOr(WorkflowPartialReason),
  },
  events: [WorkflowFinished],
  rejects: [WorkflowNotFound, InvalidWorkflowTransition],
}) {}

export const isWorkflowEnded = (status: WorkflowStatus): boolean =>
  status === "finished" ||
  status === "failed" ||
  status === "stopped" ||
  status === "declined";

export const presentWorkflow = (
  state: WorkflowState,
  workflowId: WorkflowId
): WorkflowRecord | WorkflowNotFound =>
  state._tag === "Workflow" ? state : new WorkflowNotFound({ workflowId });

const nodeOf = (
  workflow: WorkflowRecord,
  nodeId: NodeId
): Option.Option<WorkflowNode> =>
  Option.fromUndefinedOr(workflow.nodes.find((node) => node.nodeId === nodeId));

const updateNode = (
  workflow: WorkflowRecord,
  nodeId: NodeId,
  change: (node: WorkflowNode) => WorkflowNode
): WorkflowRecord => ({
  ...workflow,
  nodes: workflow.nodes.map((node) =>
    node.nodeId === nodeId ? change(node) : node
  ),
});

const invalid = (
  workflowId: WorkflowId,
  workflow: WorkflowRecord,
  transition: WorkflowTransition
): InvalidWorkflowTransition =>
  new InvalidWorkflowTransition({
    workflowId,
    status: workflow.status,
    transition,
  });

export const approvedEvent = (
  workflow: WorkflowRecord,
  budget: Option.Option<Budget>,
  runOnOne: boolean,
  decider: Decider
): WorkflowApproved =>
  new WorkflowApproved({
    budget: Option.getOrElse(budget, () => workflow.envelope.budget),
    runOnOne,
    decider,
  });

const uniqueTitles = (titles: ReadonlyArray<Title>): ReadonlyArray<Title> =>
  titles.filter((title, index) => titles.indexOf(title) === index);

const hardLineReached = (workflow: WorkflowRecord): boolean =>
  workflow.hardLineCrossed ||
  budgetLineReached(workflow.budget, workflow.spent, "hard");

const envelopeProblem = (
  workflow: WorkflowRecord,
  command: ReserveNode
): Option.Option<EnvelopeExceededReason> => {
  if (Option.isSome(command.briefId)) {
    return Option.none();
  }

  if (workflow.nodes.length >= workflow.envelope.maxNodes) {
    return Option.some("node_cap");
  }

  const granted = workflow.envelope.models.filter(
    (model) => model.spec === command.model
  );

  if (granted.length === 0) {
    return Option.some("model");
  }

  if (command.write && !granted.some((model) => model.write)) {
    return Option.some("write");
  }

  return workflow.envelope.modes.some((mode) =>
    isModeWithin(command.mode, mode)
  )
    ? Option.none()
    : Option.some("mode");
};

const reserveEvents = (
  workflow: WorkflowRecord,
  command: ReserveNode
): ReadonlyArray<PhaseAdded | NodeReserved> => {
  const reserved = new NodeReserved({
    nodeId: command.nodeId,
    phase: command.phase,
    label: command.label,
    model: command.model,
    write: command.write,
    mode: command.mode,
    briefId: command.briefId,
  });

  return Option.isSome(command.phase) &&
    !workflow.phases.includes(command.phase.value)
    ? [new PhaseAdded({ title: command.phase.value }), reserved]
    : [reserved];
};

const spendEvents = (
  workflow: WorkflowRecord,
  node: WorkflowNode,
  receipt: SpendReceipt
): ReadonlyArray<SpendRecorded | BudgetThresholdCrossed> => {
  const spentAfter = addSpend(workflow.spent, receipt);
  const recorded = new SpendRecorded({
    nodeId: node.nodeId,
    receipt,
    nodeSpentAfter: addSpend(node.spent, receipt),
    spentAfter,
  });
  const crossed = (line: BudgetLine) =>
    new BudgetThresholdCrossed({
      threadId: workflow.threadId,
      line,
      budget: workflow.budget,
      spent: spentAfter,
    });
  const soft =
    !workflow.softLineCrossed &&
    budgetLineReached(workflow.budget, spentAfter, "soft");
  const hard =
    !workflow.hardLineCrossed &&
    budgetLineReached(workflow.budget, spentAfter, "hard");

  return [
    recorded,
    ...(soft ? [crossed("soft")] : []),
    ...(hard ? [crossed("hard")] : []),
  ];
};

export class Workflow extends Domain.Aggregate(
  "Workflow",
  {
    id: WorkflowId,
    state: WorkflowState,
    initial: { _tag: "Absent" },
    invariants: {
      HardLineImpliesSoftLine: (workflow) =>
        workflow._tag !== "Workflow" ||
        !workflow.hardLineCrossed ||
        workflow.softLineCrossed,
      SpendIsNonNegative: (workflow) =>
        workflow._tag !== "Workflow" ||
        (workflow.spent.tokens >= 0 &&
          workflow.spent.listMicros >= 0 &&
          workflow.spent.unpricedTokens >= 0),
      NodesAreUnique: (workflow) =>
        workflow._tag !== "Workflow" ||
        new Set(workflow.nodes.map((node) => node.nodeId)).size ===
          workflow.nodes.length,
    },
    commands: [
      ProposeWorkflow,
      ApproveWorkflow,
      DeclineWorkflow,
      BeginWorkflow,
      CarryLaunch,
      AddPhase,
      ReserveNode,
      SettleNode,
      RecordSpend,
      StopNode,
      StopWorkflow,
      FinishWorkflow,
    ],
    keyOf: (command) => command.workflowId,
    decide: {
      ProposeWorkflow: (workflow, command) =>
        workflow._tag === "Workflow"
          ? new WorkflowExists({ workflowId: command.workflowId })
          : [
              new WorkflowProposed({
                threadId: command.threadId,
                origin: command.origin,
                launchRunId: command.launchRunId,
                approvalId: command.approvalId,
                name: command.name,
                description: command.description,
                args: command.args,
                envelope: command.envelope,
                callSites: command.callSites,
                phases: uniqueTitles(command.phases),
              }),
            ],
      ApproveWorkflow: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (present.status === "approved") {
          return [];
        }

        return present.status === "proposed"
          ? [
              approvedEvent(
                present,
                command.budget,
                command.runOnOne,
                command.decider
              ),
            ]
          : invalid(command.workflowId, present, "approve");
      },
      DeclineWorkflow: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (present.status === "declined") {
          return [];
        }

        return present.status === "proposed" || present.status === "approved"
          ? [new WorkflowDeclined({ reason: command.reason })]
          : invalid(command.workflowId, present, "decline");
      },
      BeginWorkflow: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (
          present.status === "running" &&
          present.launchRunId === command.runId
        ) {
          return [];
        }

        if (
          command.runId !== present.launchRunId ||
          (present.status === "declined" &&
            Option.isSome(present.declineReason) &&
            present.declineReason.value === "run_stopped")
        ) {
          return new RunAlreadyEnded({
            workflowId: command.workflowId,
            launchRunId: present.launchRunId,
          });
        }

        if (present.status !== "approved") {
          return invalid(command.workflowId, present, "begin");
        }

        return command.scriptHash === present.envelope.scriptHash
          ? [new WorkflowStarted({ runId: command.runId })]
          : new EnvelopeExceeded({
              workflowId: command.workflowId,
              reason: "script_hash",
            });
      },
      CarryLaunch: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        return (present.status === "proposed" ||
          present.status === "approved") &&
          present.launchRunId === command.from &&
          command.to !== command.from
          ? [new LaunchCarried({ runId: command.to })]
          : [];
      },
      AddPhase: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (present.status !== "approved" && present.status !== "running") {
          return invalid(command.workflowId, present, "add_phase");
        }

        return present.phases.includes(command.title)
          ? []
          : [new PhaseAdded({ title: command.title })];
      },
      ReserveNode: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (Option.isSome(nodeOf(present, command.nodeId))) {
          return [];
        }

        if (present.status !== "running") {
          return invalid(command.workflowId, present, "reserve_node");
        }

        if (hardLineReached(present)) {
          return new BudgetSpent({
            workflowId: command.workflowId,
            budget: present.budget,
            spent: present.spent,
          });
        }

        const problem = envelopeProblem(present, command);

        return Option.isSome(problem)
          ? new EnvelopeExceeded({
              workflowId: command.workflowId,
              reason: problem.value,
            })
          : reserveEvents(present, command);
      },
      SettleNode: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        const node = nodeOf(present, command.nodeId);

        if (Option.isNone(node)) {
          return new NodeNotFound({
            workflowId: command.workflowId,
            nodeId: command.nodeId,
          });
        }

        return isNodeStatusFinal(node.value.status) ||
          node.value.status === command.status
          ? []
          : [
              new NodeSettled({
                nodeId: command.nodeId,
                status: command.status,
                childThreadId: command.childThreadId,
              }),
            ];
      },
      RecordSpend: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        const node = nodeOf(present, command.nodeId);

        return Option.isSome(node)
          ? spendEvents(present, node.value, command.receipt)
          : new NodeNotFound({
              workflowId: command.workflowId,
              nodeId: command.nodeId,
            });
      },
      StopNode: Effect.fn("Workflow.StopNode")(function* (workflow, command) {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return yield* present;
        }

        yield* commandThreadFrom(present.origin);

        const node = nodeOf(present, command.nodeId);

        if (Option.isNone(node)) {
          return yield* new NodeNotFound({
            workflowId: command.workflowId,
            nodeId: command.nodeId,
          });
        }

        return isNodeStatusFinal(node.value.status)
          ? []
          : [new NodeStopped({ nodeId: command.nodeId })];
      }),
      StopWorkflow: Effect.fn("Workflow.StopWorkflow")(
        function* (workflow, command) {
          const present = presentWorkflow(workflow, command.workflowId);

          if (present._tag !== "Workflow") {
            return yield* present;
          }

          yield* commandThreadFrom(present.origin);

          if (present.status === "stopped") {
            return [];
          }

          return isWorkflowEnded(present.status)
            ? yield* invalid(command.workflowId, present, "stop")
            : [
                new WorkflowStopped({
                  threadId: present.threadId,
                  approvalId: present.approvalId,
                  started: present.status === "running",
                }),
              ];
        }
      ),
      FinishWorkflow: (workflow, command) => {
        const present = presentWorkflow(workflow, command.workflowId);

        if (present._tag !== "Workflow") {
          return present;
        }

        if (isWorkflowEnded(present.status)) {
          return [];
        }

        return present.status === "running" ||
          (present.status === "approved" && command.status === "stopped")
          ? [
              new WorkflowFinished({
                status: command.status,
                partialReason: command.partialReason,
              }),
            ]
          : invalid(command.workflowId, present, "finish");
      },
    },
    evolve: {
      WorkflowProposed: (workflow, event, envelope) =>
        workflow._tag === "Workflow"
          ? workflow
          : {
              _tag: "Workflow" as const,
              threadId: event.threadId,
              origin: event.origin,
              launchRunId: event.launchRunId,
              approvalId: event.approvalId,
              name: event.name,
              description: event.description,
              args: event.args,
              envelope: event.envelope,
              callSites: event.callSites,
              status: "proposed" as const,
              runOnOne: false,
              budget: event.envelope.budget,
              phases: event.phases,
              nodes: [],
              spent: NOTHING_SPENT,
              softLineCrossed: false,
              hardLineCrossed: false,
              decider: Option.none(),
              declineReason: Option.none(),
              proposedAt: envelope.at,
              startedAt: Option.none(),
              endedAt: Option.none(),
            },
      WorkflowApproved: (workflow, event) =>
        workflow._tag === "Workflow"
          ? {
              ...workflow,
              status: "approved" as const,
              budget: event.budget,
              runOnOne: event.runOnOne,
              decider: Option.some(event.decider),
            }
          : workflow,
      WorkflowDeclined: (workflow, event, envelope) =>
        workflow._tag === "Workflow"
          ? {
              ...workflow,
              status: "declined" as const,
              declineReason: Option.some(event.reason),
              endedAt: Option.some(envelope.at),
            }
          : workflow,
      WorkflowStarted: (workflow, _, envelope) =>
        workflow._tag === "Workflow"
          ? {
              ...workflow,
              status: "running" as const,
              startedAt: Option.some(envelope.at),
            }
          : workflow,
      LaunchCarried: (workflow, event) =>
        workflow._tag === "Workflow"
          ? { ...workflow, launchRunId: event.runId }
          : workflow,
      PhaseAdded: (workflow, event) =>
        workflow._tag === "Workflow" && !workflow.phases.includes(event.title)
          ? { ...workflow, phases: [...workflow.phases, event.title] }
          : workflow,
      NodeReserved: (workflow, event) =>
        workflow._tag === "Workflow" &&
        Option.isNone(nodeOf(workflow, event.nodeId))
          ? {
              ...workflow,
              nodes: [
                ...workflow.nodes,
                {
                  nodeId: event.nodeId,
                  phase: event.phase,
                  label: event.label,
                  model: event.model,
                  write: event.write,
                  mode: event.mode,
                  briefId: event.briefId,
                  status: "queued" as const,
                  childThreadId: Option.none(),
                  spent: NOTHING_SPENT,
                },
              ],
            }
          : workflow,
      NodeSettled: (workflow, event) =>
        workflow._tag === "Workflow"
          ? updateNode(workflow, event.nodeId, (node) => ({
              ...node,
              status: event.status,
              childThreadId: Option.isSome(event.childThreadId)
                ? event.childThreadId
                : node.childThreadId,
            }))
          : workflow,
      SpendRecorded: (workflow, event) =>
        workflow._tag === "Workflow"
          ? {
              ...updateNode(workflow, event.nodeId, (node) => ({
                ...node,
                spent: event.nodeSpentAfter,
              })),
              spent: event.spentAfter,
            }
          : workflow,
      BudgetThresholdCrossed: (workflow, event) => {
        if (workflow._tag !== "Workflow") {
          return workflow;
        }

        return event.line === "hard"
          ? { ...workflow, softLineCrossed: true, hardLineCrossed: true }
          : { ...workflow, softLineCrossed: true };
      },
      NodeStopped: (workflow, event) =>
        workflow._tag === "Workflow"
          ? updateNode(workflow, event.nodeId, (node) => ({
              ...node,
              status: "stopped" as const,
            }))
          : workflow,
      WorkflowStopped: (workflow, _, envelope) =>
        workflow._tag === "Workflow" && !isWorkflowEnded(workflow.status)
          ? {
              ...workflow,
              status: "stopped" as const,
              endedAt: Option.some(envelope.at),
            }
          : workflow,
      WorkflowFinished: (workflow, event, envelope) =>
        workflow._tag === "Workflow"
          ? {
              ...workflow,
              status: event.status,
              endedAt: Option.some(envelope.at),
            }
          : workflow,
    },
  },
  {
    description:
      "A model-authored workflow script: its frozen envelope, launch run, phases, node ledger and spend against its budget.",
  }
) {}
