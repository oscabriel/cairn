import { Schema } from "effect";

import {
  ApprovalId,
  DisplayText,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ThinkingLevel } from "./Models.ts";
import { ModelSpec } from "./ModelSpecs.ts";
import { Budget, Micros } from "./Spend.ts";

export const RuntimeMode = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

export type RuntimeMode = typeof RuntimeMode.Type;

export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";

export const ApprovalDecision = Schema.Literals([
  "accept",
  "accept_for_thread",
  "accept_sample",
  "decline",
  "revise",
]);

export type ApprovalDecision = typeof ApprovalDecision.Type;

export const RuntimeRequestKind = Schema.Literals([
  "executor-call",
  "tool-call",
  "user-input",
  "sign-in",
  "brief",
  "criteria",
]);

export type RuntimeRequestKind = typeof RuntimeRequestKind.Type;

export const ApprovalStatus = Schema.Literals([
  "pending",
  "accepted",
  "declined",
  "expired",
  "cancelled",
  "revised",
]);

export type ApprovalStatus = typeof ApprovalStatus.Type;

export const ApprovalRoute = Schema.Literals(["user", "parent"]);

export type ApprovalRoute = typeof ApprovalRoute.Type;

export const EpochMillis = NonNegativeInt;

export const JsonObject = Schema.Record(Schema.String, Schema.Json);

export type JsonObject = typeof JsonObject.Type;

export const Decider = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("mode"), mode: RuntimeMode }),
  Schema.Struct({ kind: Schema.Literal("envelope"), approvalId: ApprovalId }),
  Schema.Struct({
    kind: Schema.Literal("judge"),
    runId: TrimmedNonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("expiry") }),
  Schema.Struct({
    kind: Schema.Literal("system"),
    why: Schema.Literals(["run-stopped", "boot", "superseded"]),
  }),
]);

export type Decider = typeof Decider.Type;

export const QuestionOption = Schema.Struct({
  label: DisplayText,
  description: Schema.NullOr(DisplayText),
  recommended: Schema.Boolean,
});

export type QuestionOption = typeof QuestionOption.Type;

export const Question = Schema.Struct({
  header: DisplayText.check(Schema.isMaxLength(80)),
  question: DisplayText,
  options: Schema.Array(QuestionOption).check(Schema.isMaxLength(9)),
  multiSelect: Schema.Boolean,
  allowCustomAnswer: Schema.Boolean,
});

export type Question = typeof Question.Type;

export const QuestionAnswer = Schema.Struct({
  index: NonNegativeInt,
  picks: Schema.Array(DisplayText),
  custom: Schema.NullOr(DisplayText),
});

export type QuestionAnswer = typeof QuestionAnswer.Type;

export const JudgeRef = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("command"),
    argv: Schema.NonEmptyArray(Schema.String),
    expectExit: NonNegativeInt,
    timeoutSec: PositiveInt.check(Schema.isLessThanOrEqualTo(3600)),
  }),
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({
    kind: Schema.Literal("model"),
    spec: Schema.NullOr(ModelSpec),
    rubric: DisplayText,
  }),
  Schema.Struct({
    kind: Schema.Literal("verification"),
    recipe: TrimmedNonEmptyString,
  }),
]);

export type JudgeRef = typeof JudgeRef.Type;

export const Verdict = Schema.Struct({
  at: EpochMillis,
  ok: Schema.Boolean,
  judge: JudgeRef,
  evidence: Schema.Struct({
    exit: Schema.NullOr(Schema.Int),
    tail: Schema.NullOr(Schema.String),
    sha: Schema.NullOr(TrimmedNonEmptyString),
    model: Schema.NullOr(TrimmedNonEmptyString),
    note: Schema.NullOr(DisplayText),
  }),
  runId: TrimmedNonEmptyString,
});

export type Verdict = typeof Verdict.Type;

export const CriterionState = Schema.Literals(["open", "met", "failed"]);

export type CriterionState = typeof CriterionState.Type;

export const Criterion = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: DisplayText,
  judge: JudgeRef,
  state: CriterionState,
  verdict: Schema.NullOr(Verdict),
  tries: NonNegativeInt,
  changedAt: EpochMillis,
});

export type Criterion = typeof Criterion.Type;

export const CriterionProposal = Schema.Struct({
  text: DisplayText,
  judge: JudgeRef,
});

export type CriterionProposal = typeof CriterionProposal.Type;

export const BriefWorkspace = Schema.Literals(["worktree", "shared"]);

export type BriefWorkspace = typeof BriefWorkspace.Type;

export const WakeMode = Schema.Literals(["answer", "quiet"]);

export type WakeMode = typeof WakeMode.Type;

export const Brief = Schema.Struct({
  type: Schema.Literal("brief"),
  title: DisplayText.check(Schema.isMaxLength(80)),
  task: DisplayText,
  why: DisplayText,
  avoid: Schema.Array(DisplayText).check(Schema.isMaxLength(20)),
  doneWhen: Schema.NonEmptyArray(CriterionProposal),
  workspace: BriefWorkspace,
  base: Schema.NullOr(TrimmedNonEmptyString),
  writes: Schema.Array(TrimmedNonEmptyString),
  model: Schema.NullOr(ModelSpec),
  thinking: Schema.NullOr(ThinkingLevel),
  mode: RuntimeMode,
  mayCommit: Schema.Boolean,
  budget: Budget,
  resultSchema: Schema.NullOr(JsonObject),
  wake: WakeMode,
  decisions: Schema.Array(Question).check(Schema.isMaxLength(9)),
});

export type Brief = typeof Brief.Type;

export const NodeArms = Schema.Literals(["host", "stone"]);

export type NodeArms = typeof NodeArms.Type;

export const EnvelopeModel = Schema.Struct({
  spec: ModelSpec,
  readonly: Schema.Boolean,
  arms: NodeArms,
});

export type EnvelopeModel = typeof EnvelopeModel.Type;

export const Envelope = Schema.Struct({
  scriptHash: Schema.NullOr(TrimmedNonEmptyString),
  maxNodes: PositiveInt.check(Schema.isLessThanOrEqualTo(1000)),
  maxConcurrent: PositiveInt.check(Schema.isLessThanOrEqualTo(32)),
  models: Schema.Array(EnvelopeModel),
  modes: Schema.Array(RuntimeMode),
  writes: Schema.Array(TrimmedNonEmptyString),
  budget: Budget,
});

export type Envelope = typeof Envelope.Type;

export const CallSite = Schema.Struct({
  spec: ModelSpec,
  label: DisplayText,
  phase: Schema.NullOr(DisplayText),
  schemaName: Schema.NullOr(TrimmedNonEmptyString),
  readonly: Schema.Boolean,
  arms: NodeArms,
  maxCount: Schema.NullOr(PositiveInt),
});

export type CallSite = typeof CallSite.Type;

export const WorkflowEstimate = Schema.Struct({
  nodes: NonNegativeInt,
  tokensLow: NonNegativeInt,
  tokensHigh: NonNegativeInt,
  listMicrosLow: Schema.NullOr(NonNegativeInt),
  listMicrosHigh: Schema.NullOr(NonNegativeInt),
  basis: DisplayText,
});

export type WorkflowEstimate = typeof WorkflowEstimate.Type;

export const WorkflowPhase = Schema.Struct({
  title: DisplayText.check(Schema.isMaxLength(120)),
  detail: Schema.NullOr(DisplayText),
});

export type WorkflowPhase = typeof WorkflowPhase.Type;

export const WorkflowLaunch = Schema.Struct({
  type: Schema.Literal("workflow"),
  workflowId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: DisplayText,
  phases: Schema.Array(WorkflowPhase),
  scriptHash: TrimmedNonEmptyString,
  scriptRef: TrimmedNonEmptyString,
  args: Schema.Json,
  callSites: Schema.Array(CallSite),
  nodes: Schema.Struct({ count: NonNegativeInt, unbounded: Schema.Boolean }),
  estimate: Schema.NullOr(WorkflowEstimate),
  envelope: Envelope,
});

export type WorkflowLaunch = typeof WorkflowLaunch.Type;

export const LaunchEdits = Schema.Struct({
  budget: Budget,
});

export type LaunchEdits = typeof LaunchEdits.Type;

export const QuestionSource = Schema.Literals(["tool", "answer"]);

export type QuestionSource = typeof QuestionSource.Type;

export const QuestionsPayload = Schema.Struct({
  type: Schema.Literal("questions"),
  questions: Schema.NonEmptyArray(Question).check(Schema.isMaxLength(9)),
  source: Schema.optionalKey(QuestionSource),
});

export type QuestionsPayload = typeof QuestionsPayload.Type;

export const CriteriaPayload = Schema.Struct({
  type: Schema.Literal("criteria"),
  criteria: Schema.NonEmptyArray(CriterionProposal),
});

export type CriteriaPayload = typeof CriteriaPayload.Type;

export const BudgetRaisePayload = Schema.Struct({
  type: Schema.Literal("budget-raise"),
  scope: TrimmedNonEmptyString,
  title: Schema.optionalKey(DisplayText),
  spent: Schema.optionalKey(
    Schema.Struct({ tokens: NonNegativeInt, listMicros: Micros })
  ),
  from: Budget,
  to: Budget,
});

export type BudgetRaisePayload = typeof BudgetRaisePayload.Type;

export const PROGRAM_CODE_LIMIT_BYTES = 32_768;

const utf8Width = (point: number): number => {
  if (point < 0x80) {
    return 1;
  }

  if (point < 0x8_00) {
    return 2;
  }

  return point < 0x1_00_00 ? 3 : 4;
};

const utf8Length = (text: string): number => {
  let bytes = 0;

  for (const char of text) {
    bytes += utf8Width(char.codePointAt(0) ?? 0);
  }

  return bytes;
};

export const ProgramPayload = Schema.Struct({
  type: Schema.Literal("program"),
  code: Schema.String.check(
    Schema.isMaxLength(PROGRAM_CODE_LIMIT_BYTES),
    Schema.makeFilter(
      (code: string) =>
        utf8Length(code) <= PROGRAM_CODE_LIMIT_BYTES ||
        `a program must fit the wire's ${PROGRAM_CODE_LIMIT_BYTES} bytes`,
      { identifier: "ProgramCodeBytes" }
    )
  ),
});

export type ProgramPayload = typeof ProgramPayload.Type;

export const ApprovalPayload = Schema.Union([
  Brief,
  WorkflowLaunch,
  QuestionsPayload,
  CriteriaPayload,
  BudgetRaisePayload,
  ProgramPayload,
]);

export type ApprovalPayload = typeof ApprovalPayload.Type;

export const ApprovalAnswer = Schema.Struct({
  decision: ApprovalDecision,
  answers: Schema.NullOr(Schema.Array(QuestionAnswer)),
  note: Schema.NullOr(DisplayText),
  launch: Schema.NullOr(LaunchEdits),
});

export type ApprovalAnswer = typeof ApprovalAnswer.Type;

export const APPROVALS_DOCUMENT = "cairn.approvals";

export const APPROVALS_VERSION = 3;

export const ApprovalRecord = Schema.Struct({
  id: ApprovalId,
  toolTaskId: NonNegativeInt,
  tool: TrimmedNonEmptyString,
  kind: RuntimeRequestKind,
  summary: DisplayText,
  status: ApprovalStatus,
  askedAt: EpochMillis,
  expiresAt: EpochMillis,
  answeredAt: Schema.NullOr(EpochMillis),
  run: Schema.NullOr(Schema.Literals(["started", "done"])),
  executorRequestId: Schema.NullOr(TrimmedNonEmptyString),
  payload: Schema.NullOr(ApprovalPayload),
  answer: Schema.NullOr(ApprovalAnswer),
  decidedBy: Schema.NullOr(Decider),
  reason: Schema.NullOr(DisplayText),
  route: ApprovalRoute,
  escalatedAt: Schema.NullOr(EpochMillis),
  supersedes: Schema.NullOr(ApprovalId),
  started: Schema.NullOr(Schema.Struct({ childThreadId: ThreadId })),
  briefHash: Schema.NullOr(TrimmedNonEmptyString),
  mirrorOf: Schema.NullOr(
    Schema.Struct({ threadId: ThreadId, approvalId: ApprovalId })
  ),
});

export type ApprovalRecord = typeof ApprovalRecord.Type;

export const ApprovalsDocument = Schema.Struct({
  items: Schema.Record(Schema.String, ApprovalRecord),
});

export type ApprovalsDocument = typeof ApprovalsDocument.Type;

export const PERMISSIONS_DOCUMENT = "cairn.permissions";

export const PermissionsDocument = Schema.Struct({
  mode: RuntimeMode,
  allow: Schema.Array(TrimmedNonEmptyString),
});

export type PermissionsDocument = typeof PermissionsDocument.Type;

export const GOAL_DOCUMENT = "cairn.goal";

export const GoalDocument = Schema.Struct({
  objective: DisplayText,
  criteria: Schema.Array(Criterion),
  envelope: Schema.NullOr(Envelope),
  closedAt: Schema.NullOr(EpochMillis),
  closedBy: Schema.NullOr(Decider),
});

export type GoalDocument = typeof GoalDocument.Type;

export const SetCriteriaInput = Schema.Struct({
  threadId: ThreadId,
  objective: Schema.OptionFromOptionalKey(DisplayText),
  criteria: Schema.Array(CriterionProposal).check(Schema.isMaxLength(32)),
});

export type SetCriteriaInput = typeof SetCriteriaInput.Type;

export const MarkCriterionInput = Schema.Struct({
  threadId: ThreadId,
  criterionId: TrimmedNonEmptyString,
  ok: Schema.Boolean,
  note: Schema.OptionFromOptionalKey(DisplayText),
});

export type MarkCriterionInput = typeof MarkCriterionInput.Type;
