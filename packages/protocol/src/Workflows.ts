import { Schema } from "effect";

import {
  ApprovalId,
  ConversationId,
  DisplayText,
  EntryId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  SubmissionId,
  TaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ThinkingLevel } from "./Models.ts";
import { ModelSpec } from "./ModelSpecs.ts";
import {
  Decider,
  EpochMillis,
  NodeArms,
  WorkflowEstimate,
  WorkflowPhase,
} from "./Policy.ts";
import { Budget, Micros } from "./Spend.ts";

export const MAX_CONCURRENT_NODES = 8;

export const MAX_WORKFLOW_NODES = 1000;

export const MAX_ITEMS_PER_CALL = 4096;

export const WorkflowState = Schema.Literals([
  "proposed",
  "approved",
  "running",
  "finished",
  "failed",
  "stopped",
  "declined",
]);

export type WorkflowState = typeof WorkflowState.Type;

export const WorkflowPartialReason = Schema.Literals([
  "budget_spent",
  "stopped",
  "script_error",
  "replay_diverged",
]);

export type WorkflowPartialReason = typeof WorkflowPartialReason.Type;

export const WorkflowOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("complete") }),
  Schema.Struct({
    kind: Schema.Literal("partial"),
    reason: WorkflowPartialReason,
  }),
]);

export type WorkflowOutcome = typeof WorkflowOutcome.Type;

export const NodeState = Schema.Literals([
  "reserved",
  "running",
  "held",
  "settled",
  "failed",
  "stopped",
  "refused",
  "start_unknown",
  "stop_unknown",
]);

export type NodeState = typeof NodeState.Type;

export const NodeStage = Schema.Literals([
  "reserved",
  "child_created",
  "submitted",
  "answered",
  "validated",
  "verified",
]);

export type NodeStage = typeof NodeStage.Type;

export const NodeRefusal = Schema.Literals([
  "budget_spent",
  "outside_grant",
  "node_cap",
  "no_provider",
]);

export type NodeRefusal = typeof NodeRefusal.Type;

export const NodeReceipt = Schema.Struct({
  answerEntry: Schema.NullOr(EntryId),
  input: NonNegativeInt,
  output: NonNegativeInt,
  cacheRead: NonNegativeInt,
  cacheWrite: NonNegativeInt,
  totalTokens: NonNegativeInt,
  listMicros: Schema.NullOr(NonNegativeInt),
  toolCalls: NonNegativeInt,
  durationMs: NonNegativeInt,
});

export type NodeReceipt = typeof NodeReceipt.Type;

export const NodeRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  workflowId: TrimmedNonEmptyString,
  key: Schema.NullOr(TrimmedNonEmptyString),
  label: DisplayText,
  phase: Schema.NullOr(DisplayText),
  index: NonNegativeInt,
  requestId: TrimmedNonEmptyString,
  briefId: Schema.NullOr(ApprovalId),
  model: Schema.NullOr(ModelSpec),
  provider: Schema.NullOr(TrimmedNonEmptyString),
  modelId: Schema.NullOr(TrimmedNonEmptyString),
  effort: Schema.NullOr(TrimmedNonEmptyString),
  thinkingLevel: Schema.optionalKey(Schema.NullOr(ThinkingLevel)),
  readonly: Schema.Boolean,
  arms: NodeArms,
  state: NodeState,
  stage: NodeStage,
  childThreadId: Schema.NullOr(ThreadId),
  conversationId: Schema.NullOr(ConversationId),
  submissionId: Schema.NullOr(SubmissionId),
  nestedTaskId: Schema.NullOr(TaskId),
  attempt: PositiveInt,
  schemaAttempts: NonNegativeInt,
  receipt: Schema.NullOr(NodeReceipt),
  result: Schema.Json,
  resultSummary: Schema.NullOr(DisplayText),
  refusal: Schema.NullOr(NodeRefusal),
  held: Schema.NullOr(Schema.Struct({ until: Schema.NullOr(EpochMillis) })),
  startedAt: Schema.NullOr(EpochMillis),
  endedAt: Schema.NullOr(EpochMillis),
  error: Schema.NullOr(DisplayText),
});

export type NodeRecord = typeof NodeRecord.Type;

export const WorkflowSpent = Schema.Struct({
  tokens: NonNegativeInt,
  listMicros: Micros,
  unpricedTokens: NonNegativeInt,
});

export type WorkflowSpent = typeof WorkflowSpent.Type;

export const NOTHING_SPENT: WorkflowSpent = {
  tokens: 0,
  listMicros: Micros.make(0),
  unpricedTokens: 0,
};

export const WorkflowRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: DisplayText,
  phases: Schema.Array(WorkflowPhase),
  scriptHash: TrimmedNonEmptyString,
  scriptRef: TrimmedNonEmptyString,
  args: Schema.Json,
  state: WorkflowState,
  outcome: Schema.NullOr(WorkflowOutcome),
  approvalId: ApprovalId,
  decidedBy: Schema.NullOr(Decider),
  decidedAt: Schema.NullOr(EpochMillis),
  sample: Schema.NullOr(PositiveInt),
  budget: Budget,
  estimate: Schema.NullOr(WorkflowEstimate),
  codemodeTaskId: Schema.NullOr(TaskId),
  startedAt: Schema.NullOr(EpochMillis),
  endedAt: Schema.NullOr(EpochMillis),
  result: Schema.NullOr(TrimmedNonEmptyString),
  nodes: Schema.Record(Schema.String, NodeRecord),
  log: Schema.Record(
    Schema.String,
    Schema.Struct({ at: EpochMillis, text: DisplayText })
  ),
  spent: WorkflowSpent,
  softAt: Schema.NullOr(EpochMillis),
  spentAt: Schema.NullOr(EpochMillis),
});

export type WorkflowRecord = typeof WorkflowRecord.Type;

export const WORKFLOWS_DOCUMENT = "cairn.workflows";

export const WorkflowsDocument = Schema.Struct({
  items: Schema.Record(Schema.String, WorkflowRecord),
});

export type WorkflowsDocument = typeof WorkflowsDocument.Type;

export const WorkflowStopInput = Schema.Struct({
  threadId: ThreadId,
  workflowId: TrimmedNonEmptyString,
});

export type WorkflowStopInput = typeof WorkflowStopInput.Type;

export const WorkflowStopNodeInput = Schema.Struct({
  threadId: ThreadId,
  workflowId: TrimmedNonEmptyString,
  nodeId: TrimmedNonEmptyString,
});

export type WorkflowStopNodeInput = typeof WorkflowStopNodeInput.Type;

export const WorkflowListInput = Schema.Struct({
  projectId: Schema.OptionFromNullOr(ProjectId),
});

export type WorkflowListInput = typeof WorkflowListInput.Type;

export const RecipeSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: DisplayText,
  whenToUse: Schema.OptionFromNullOr(DisplayText),
  source: Schema.Literals(["built-in", "project"]),
  path: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  phases: Schema.Array(
    Schema.Struct({
      title: DisplayText,
      detail: Schema.OptionFromNullOr(DisplayText),
    })
  ),
});

export type RecipeSummary = typeof RecipeSummary.Type;

export const RecipeList = Schema.Struct({
  recipes: Schema.Array(RecipeSummary),
});

export type RecipeList = typeof RecipeList.Type;

export const EventName = Schema.Literals([
  "approval.answered",
  "brief.approved",
  "workflow.proposed",
  "workflow.started",
  "workflow.finished",
  "workflow.node.settled",
  "workflow.node.refused",
  "workflow.node.stopped",
  "workflow.budget.soft",
  "workflow.budget.spent",
  "subagent.result",
]);

export type EventName = typeof EventName.Type;

export const EventEnvelope = Schema.Struct({
  v: PositiveInt,
  at: EpochMillis,
  data: Schema.Json,
  context: Schema.NullOr(Schema.Json),
});

export type EventEnvelope = typeof EventEnvelope.Type;

export const EVENTS_DOCUMENT = "cairn.events";

export const ReactorCursor = Schema.Struct({
  logConversationId: ConversationId,
  entryId: Schema.NullOr(EntryId),
});

export type ReactorCursor = typeof ReactorCursor.Type;

export const EventsDocument = Schema.Struct({
  logConversationId: Schema.NullOr(ConversationId),
  logMonth: Schema.NullOr(TrimmedNonEmptyString),
  cursors: Schema.Record(Schema.String, ReactorCursor),
});

export type EventsDocument = typeof EventsDocument.Type;

export const ReactorStatus = Schema.Struct({
  reactor: TrimmedNonEmptyString,
  lag: NonNegativeInt,
  lastHandledAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  lastFailure: Schema.OptionFromNullOr(
    Schema.Struct({ at: Schema.DateTimeUtc, message: DisplayText })
  ),
  failuresInARow: NonNegativeInt,
});

export type ReactorStatus = typeof ReactorStatus.Type;

export const EventStatus = Schema.Struct({
  reactors: Schema.Array(ReactorStatus),
});

export type EventStatus = typeof EventStatus.Type;
