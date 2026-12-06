import { Schema } from "effect";

import {
  ApprovalId,
  ConversationId,
  DisplayText,
  EntryId,
  NonNegativeInt,
  PositiveInt,
  TaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ModelRef } from "./Models.ts";
import { ModelSpec, ResolvedModel } from "./ModelSpecs.ts";
import {
  ApprovalPayload,
  BriefWorkspace,
  EpochMillis,
  JsonObject,
  RuntimeMode,
  RuntimeRequestKind,
  WakeMode,
} from "./Policy.ts";

export const MAX_SUBAGENT_DEPTH = 2;

export const MAX_LIVE_CHILDREN = 8;

export const MAX_LIVE_CHILDREN_PER_BRAIN = 32;

export const BRIEF_EXPIRY_DAYS = 7;

export const SubagentSpawnDetails = Schema.Struct({
  threadId: ThreadId,
});

export type SubagentSpawnDetails = typeof SubagentSpawnDetails.Type;

export const RelationshipToParent = Schema.Literals(["subagent"]);

export type RelationshipToParent = typeof RelationshipToParent.Type;

export const ThreadLineage = Schema.Struct({
  parentThreadId: ThreadId,
  relationshipToParent: RelationshipToParent,
  rootThreadId: ThreadId,
});

export type ThreadLineage = typeof ThreadLineage.Type;

export const SubagentTally = Schema.Struct({
  working: NonNegativeInt,
  asking: NonNegativeInt,
  settled: NonNegativeInt,
  failed: NonNegativeInt,
});

export type SubagentTally = typeof SubagentTally.Type;

export const NO_SUBAGENTS: SubagentTally = {
  working: 0,
  asking: 0,
  settled: 0,
  failed: 0,
};

export const SubagentStopPolicy = Schema.Literals(["keep", "stop"]);

export type SubagentStopPolicy = typeof SubagentStopPolicy.Type;

export const SettlementOutcome = Schema.Literals([
  "completed",
  "stopped",
  "failed",
]);

export type SettlementOutcome = typeof SettlementOutcome.Type;

const CheckCommand = {
  argv: Schema.NonEmptyArray(Schema.String),
  expectExit: NonNegativeInt,
};

export const CheckRan = Schema.Struct({
  verdict: Schema.Literals(["met", "notMet"]),
  ...CheckCommand,
  exit: Schema.NullOr(Schema.Int),
  tail: Schema.NullOr(Schema.String),
  sha: Schema.NullOr(TrimmedNonEmptyString),
  note: Schema.NullOr(DisplayText),
  at: EpochMillis,
});

export type CheckRan = typeof CheckRan.Type;

export const CheckNotRun = Schema.Struct({
  verdict: Schema.Literal("notRun"),
  ...CheckCommand,
  why: DisplayText,
  at: EpochMillis,
});

export type CheckNotRun = typeof CheckNotRun.Type;

export const SubagentCheck = Schema.Union([CheckRan, CheckNotRun]);

export type SubagentCheck = typeof SubagentCheck.Type;

export const ChildCheck = Schema.Union([
  Schema.Struct({
    verdict: Schema.Literals(["pending", "running"]),
    ...CheckCommand,
  }),
  CheckRan,
  CheckNotRun,
]);

export type ChildCheck = typeof ChildCheck.Type;

export const SubagentSettlement = Schema.Struct({
  subagent: ThreadId,
  seq: PositiveInt,
  outcome: SettlementOutcome,
  summary: DisplayText,
  divergence: DisplayText,
  payload: Schema.Json,
  commit: Schema.NullOr(TrimmedNonEmptyString),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  turns: Schema.Struct({ thisRun: NonNegativeInt, total: NonNegativeInt }),
  error: Schema.NullOr(DisplayText),
  usageLimit: Schema.Boolean,
  check: Schema.optionalKey(SubagentCheck),
});

export type SubagentSettlement = typeof SubagentSettlement.Type;

export const SUBAGENT_RESULT_ENTRY = "cairn.subagent-result";

export const BRIEF_ANSWER_ENTRY = "cairn.brief-answer";

export const SubagentStatus = Schema.Literals([
  "working",
  "waiting",
  "settled",
]);

export type SubagentStatus = typeof SubagentStatus.Type;

export const SubagentQuestionState = Schema.Literals([
  "pending",
  "answered",
  "escalated",
  "cancelled",
]);

export type SubagentQuestionState = typeof SubagentQuestionState.Type;

export const ChildWorktree = Schema.Struct({
  path: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
  baseSha: TrimmedNonEmptyString,
});

export type ChildWorktree = typeof ChildWorktree.Type;

export const DispatchRecord = Schema.Struct({
  spec: Schema.NullOr(ModelSpec),
  resolved: ResolvedModel,
  previewed: Schema.NullOr(ModelRef),
  dispatchedAt: EpochMillis,
});

export type DispatchRecord = typeof DispatchRecord.Type;

export const SettlementMark = Schema.Struct({
  seq: PositiveInt,
  outcome: SettlementOutcome,
  answerEntry: Schema.NullOr(EntryId),
  reportedAt: EpochMillis,
  inputs: Schema.Array(Schema.String),
});

export type SettlementMark = typeof SettlementMark.Type;

export const RunMark = Schema.Union([
  Schema.Struct({
    run: Schema.String,
    phase: Schema.Literal("nudge"),
    seq: PositiveInt,
    inputs: Schema.Array(Schema.String),
    quiet: Schema.Boolean,
  }),
  Schema.Struct({
    run: Schema.String,
    phase: Schema.Literal("settled"),
    seq: PositiveInt,
  }),
]);

export type RunMark = typeof RunMark.Type;

export const SubagentRecord = Schema.Struct({
  threadId: ThreadId,
  conversationId: ConversationId,
  anchorTaskId: TaskId,
  briefApprovalId: ApprovalId,
  description: DisplayText,
  dispatch: DispatchRecord,
  isolation: BriefWorkspace,
  worktree: Schema.NullOr(ChildWorktree),
  status: SubagentStatus,
  wake: WakeMode,
  settlements: Schema.Array(SettlementMark),
  runs: Schema.Array(RunMark),
  delivered: NonNegativeInt,
  questions: Schema.Record(
    Schema.String,
    Schema.Struct({
      state: SubagentQuestionState,
      escalatedAt: Schema.NullOr(EpochMillis),
    })
  ),
  inputs: Schema.Record(Schema.String, TaskId),
});

export type SubagentRecord = typeof SubagentRecord.Type;

export const SUBAGENTS_DOCUMENT = "cairn.subagents";

export const SubagentsDocument = Schema.Struct({
  items: Schema.Record(Schema.String, SubagentRecord),
});

export type SubagentsDocument = typeof SubagentsDocument.Type;

export const ChildReport = Schema.Struct({
  summary: DisplayText,
  divergence: DisplayText,
  payload: Schema.Json,
  commit: Schema.NullOr(TrimmedNonEmptyString),
});

export type ChildReport = typeof ChildReport.Type;

export const CHILD_DOCUMENT = "cairn.child";

export const ChildDocument = Schema.Struct({
  key: TrimmedNonEmptyString,
  parentThreadId: ThreadId,
  parentConversationId: ConversationId,
  rootThreadId: ThreadId,
  depth: PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_SUBAGENT_DEPTH)),
  briefApprovalId: ApprovalId,
  resultSchema: Schema.NullOr(JsonObject),
  attempts: NonNegativeInt,
  report: Schema.NullOr(ChildReport),
  permissionMode: RuntimeMode,
  check: Schema.optionalKey(ChildCheck),
});

export type ChildDocument = typeof ChildDocument.Type;

export const EscalationStatus = Schema.Literals(["open", "resolved"]);

export type EscalationStatus = typeof EscalationStatus.Type;

export const Escalation = Schema.Struct({
  childThreadId: ThreadId,
  kind: RuntimeRequestKind,
  payload: Schema.NullOr(ApprovalPayload),
  askedAt: EpochMillis,
  escalatedAt: EpochMillis,
  why: DisplayText,
  status: EscalationStatus,
});

export type Escalation = typeof Escalation.Type;

export const ESCALATIONS_DOCUMENT = "cairn.escalations";

export const EscalationsDocument = Schema.Struct({
  items: Schema.Record(Schema.String, Escalation),
});

export type EscalationsDocument = typeof EscalationsDocument.Type;

export const RESULT_DOCUMENT = "cairn.result";

export const ResultDocument = Schema.Struct({
  result: Schema.Json,
  divergence: DisplayText,
  attempts: PositiveInt,
});

export type ResultDocument = typeof ResultDocument.Type;
