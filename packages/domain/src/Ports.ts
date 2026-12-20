import { Context, Effect, Option, Schema } from "effect";
import type { DateTime } from "effect";

import { CancelReason } from "./aggregates/Approval.ts";
import {
  CapturedCheckpoint,
  CheckpointTurn,
  CommitId,
  FailedCheckpoint,
} from "./aggregates/Checkpoint.ts";
import { ParentStop, TitleBasis, ToolSwitches } from "./aggregates/Thread.ts";
import type { ForkPoint } from "./aggregates/Thread.ts";
import type { AttachmentId } from "./Ids.ts";
import {
  ApprovalId,
  BrainId,
  CriterionId,
  DeviceId,
  JudgeRunId,
  ProjectId,
  RunId,
  ThreadId,
  WorkflowId,
} from "./Ids.ts";
import { EarlierOutcome, HandEnding } from "./RunOnHand.ts";
import type { SubagentStopPolicy } from "./Types.ts";
import {
  ApprovalAnswer,
  ApprovalKind,
  BRIEF_TEXT_MAX_LENGTH,
  BriefText,
  Budget,
  BudgetLine,
  CriterionSpec,
  DisplayText,
  DoneWhenCommand,
  HandFolder,
  LocalWorkspace,
  ModelSpec,
  OptionFromAbsentOrNull,
  PeerOrigin,
  Permissions,
  PreparedAttachment,
  QuestionDecision,
  ReportStatus,
  RichQuestions,
  RunFailureClass,
  RunOutcome,
  SettlementText,
  Spent,
  ThreadLineage,
  ThreadRole,
  Title,
  TrimmedNonEmptyString,
  Verdict,
  Workspace,
} from "./Types.ts";

export const RequestId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(512)
).pipe(Schema.brand("RequestId"));

export type RequestId = typeof RequestId.Type;

export const requestIdOf = (
  envelope: { readonly stream: string; readonly seq: number },
  step: string
): RequestId => RequestId.make(`${envelope.stream}:${envelope.seq}:${step}`);

export const WorkspaceFailureReason = Schema.Literals([
  "path_exists",
  "not_a_repository",
  "base_ref_missing",
  "setup_failed",
  "io",
]);

export class WorkspaceFailed extends Schema.TaggedError<WorkspaceFailed>()(
  "WorkspaceFailed",
  {
    threadId: ThreadId,
    reason: WorkspaceFailureReason,
    retryable: Schema.Boolean,
    detail: OptionFromAbsentOrNull(DisplayText).pipe(
      Schema.withConstructorDefault(Effect.succeedNone)
    ),
  }
) {}

export const PreparedWorkspace = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  workspace: LocalWorkspace,
});

export type PreparedWorkspace = typeof PreparedWorkspace.Type;

export class WorkspacePort extends Context.Service<
  WorkspacePort,
  {
    prepare(
      request: PreparedWorkspace
    ): Effect.Effect<LocalWorkspace, WorkspaceFailed>;
    release(threadId: ThreadId): Effect.Effect<void>;
    discard(threadId: ThreadId): Effect.Effect<void>;
  }
>()("cairn/domain/Ports/WorkspacePort") {}

export const HarnessOperation = Schema.Literals([
  "open",
  "model",
  "submit",
  "signal",
  "abort",
  "note",
  "permissions",
  "fork",
  "compact",
  "toolSwitches",
  "role",
]);

export class HarnessFailed extends Schema.TaggedError<HarnessFailed>()(
  "HarnessFailed",
  {
    threadId: ThreadId,
    operation: HarnessOperation,
    failureClass: RunFailureClass,
    retryable: Schema.Boolean,
  }
) {}

export const ConversationSpec = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  role: ThreadRole,
  origin: PeerOrigin,
  projectTitle: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: LocalWorkspace,
  permissions: Permissions,
});

export type ConversationSpec = typeof ConversationSpec.Type;

export interface RoleRebind extends Pick<
  ConversationSpec,
  "threadId" | "role" | "origin" | "projectTitle"
> {
  readonly heldByPlanMode: boolean;
}

export const ModelChoice = Schema.Struct({
  threadId: ThreadId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  model: Schema.OptionFromNullOr(ModelSpec),
});

export type ModelChoice = typeof ModelChoice.Type;

export const PermissionsChoice = Schema.Struct({
  threadId: ThreadId,
  permissions: Permissions,
});

export type PermissionsChoice = typeof PermissionsChoice.Type;

export const ToolSwitchesChoice = Schema.Struct({
  threadId: ThreadId,
  toolSwitches: ToolSwitches,
});

export type ToolSwitchesChoice = typeof ToolSwitchesChoice.Type;

export const TurnKind = Schema.Literals(["initial", "follow_up"]);

export const TurnInputKind = Schema.Literals(["user", "brain", "scheduled"]);

export type TurnInputKind = typeof TurnInputKind.Type;

export const TurnText = Schema.String.check(
  Schema.isMaxLength(BRIEF_TEXT_MAX_LENGTH)
);

export const TurnRequest = Schema.Struct({
  threadId: ThreadId,
  requestId: RequestId,
  kind: TurnKind,
  inputKind: TurnInputKind,
  text: Schema.OptionFromNullOr(TurnText),
  attachments: Schema.Array(PreparedAttachment),
});

export type TurnRequest = typeof TurnRequest.Type;

export const ApprovalSignal = Schema.Union([
  Schema.TaggedStruct("Answered", {
    kind: ApprovalKind,
    answer: ApprovalAnswer,
  }),
  Schema.TaggedStruct("Expired", {}),
  Schema.TaggedStruct("Cancelled", { reason: CancelReason }),
]);

export type ApprovalSignal = typeof ApprovalSignal.Type;

export const ApprovalSignalRequest = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  key: RequestId,
  signal: ApprovalSignal,
});

export type ApprovalSignalRequest = typeof ApprovalSignalRequest.Type;

export const ApprovalSignalOutcome = Schema.Literals([
  "delivered",
  "duplicate",
  "closed",
  "invalid",
  "not_found",
]);

export type ApprovalSignalOutcome = typeof ApprovalSignalOutcome.Type;

export const isSettledSignal = (outcome: ApprovalSignalOutcome): boolean =>
  outcome === "delivered" || outcome === "duplicate" || outcome === "closed";

export const AbortScope = Schema.Union([
  Schema.TaggedStruct("Conversation", { keepQueue: Schema.Boolean }),
  Schema.TaggedStruct("WorkflowScript", { workflowId: WorkflowId }),
]);

export type AbortScope = typeof AbortScope.Type;

export const DoneWhenStatus = Schema.Literals(["met", "not_met", "not_run"]);

export const DoneWhenCheck = Schema.Struct({
  status: DoneWhenStatus,
  detail: Schema.OptionFromNullOr(DisplayText),
});

export type DoneWhenCheck = typeof DoneWhenCheck.Type;

export const SummarySource = Schema.Literals(["report", "last_message"]);

export type SummarySource = typeof SummarySource.Type;

export const SettlementSummary = Schema.Struct({
  text: SettlementText,
  from: SummarySource,
  status: Schema.OptionFromNullOr(ReportStatus),
  truncated: Schema.Boolean,
});

export type SettlementSummary = typeof SettlementSummary.Type;

export const DIVERGENCE_MAX_LENGTH = 4096;

export const Divergence = Schema.String.check(
  Schema.isMaxLength(DIVERGENCE_MAX_LENGTH)
);

export const TypedResult = Schema.Struct({
  value: Schema.Json,
  divergence: Divergence,
});

export type TypedResult = typeof TypedResult.Type;

const FalseWhenAbsent = Schema.Boolean.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(false))
);

export const FolderChanges = Schema.Struct({
  text: SettlementText,
  truncated: Schema.Boolean,
  elsewhere: Schema.Array(DisplayText),
});

export type FolderChanges = typeof FolderChanges.Type;

export const RunOutcomeSummary = Schema.Struct({
  summary: Schema.OptionFromNullOr(SettlementSummary),
  errorDetail: Schema.OptionFromNullOr(DisplayText),
  result: OptionFromAbsentOrNull(TypedResult),
  resultMissing: FalseWhenAbsent,
  changes: OptionFromAbsentOrNull(FolderChanges),
});

export type RunOutcomeSummary = typeof RunOutcomeSummary.Type;

export const NO_RUN_OUTCOME: RunOutcomeSummary = {
  summary: Option.none(),
  errorDetail: Option.none(),
  result: Option.none(),
  resultMissing: false,
  changes: Option.none(),
};

export const CommandEnding = Schema.Literals([
  "exited",
  "killed",
  "timed_out",
  "stopped",
  "cut_off",
  "not_started",
]);

export type CommandEnding = typeof CommandEnding.Type;

export const HarnessNote = Schema.Union([
  Schema.TaggedStruct("Settlement", {
    childThreadId: ThreadId,
    runId: RunId,
    outcome: RunOutcome,
    errorClass: Schema.OptionFromNullOr(RunFailureClass),
    check: Schema.OptionFromNullOr(DoneWhenCheck),
    title: OptionFromAbsentOrNull(Title),
    workspace: OptionFromAbsentOrNull(Workspace),
    handTitle: Schema.optionalKey(Title),
    summary: OptionFromAbsentOrNull(SettlementSummary),
    result: OptionFromAbsentOrNull(TypedResult),
    resultMissing: FalseWhenAbsent,
    changes: OptionFromAbsentOrNull(FolderChanges),
    errorDetail: OptionFromAbsentOrNull(DisplayText),
    wakesPaused: FalseWhenAbsent,
    parentStop: OptionFromAbsentOrNull(ParentStop),
    handEnding: OptionFromAbsentOrNull(HandEnding),
    corrects: OptionFromAbsentOrNull(EarlierOutcome),
  }),
  Schema.TaggedStruct("Question", {
    childThreadId: ThreadId,
    approvalId: ApprovalId,
    title: Schema.OptionFromNullOr(Title),
    question: DisplayText,
    options: Schema.Array(DisplayText),
    questions: OptionFromAbsentOrNull(RichQuestions),
  }),
  Schema.TaggedStruct("QuestionAnswered", {
    approvalId: ApprovalId,
    question: DisplayText,
    decision: QuestionDecision,
    text: DisplayText,
    reason: OptionFromAbsentOrNull(DisplayText),
  }),
  Schema.TaggedStruct("BudgetNotice", {
    workflowId: WorkflowId,
    line: BudgetLine,
    budget: Budget,
    spent: Spent,
  }),
  Schema.TaggedStruct("CommandEnded", {
    commandId: Schema.Int,
    command: DisplayText,
    ending: CommandEnding,
    exitCode: Schema.OptionFromNullOr(Schema.Int),
    signal: Schema.OptionFromNullOr(DisplayText),
    tail: DisplayText,
    truncated: Schema.Boolean,
  }),
  Schema.TaggedStruct("ReadOnlyNotApplied", {
    childThreadId: ThreadId,
    brainId: BrainId,
  }),
  Schema.TaggedStruct("Verdict", {
    judgeRunId: JudgeRunId,
    criterionId: CriterionId,
    criterion: DisplayText,
    verdict: Verdict,
    recorded: Schema.Boolean,
  }),
]);

export type HarnessNote = typeof HarnessNote.Type;

export const NoteDelivery = Schema.Struct({
  threadId: ThreadId,
  requestId: RequestId,
  note: HarnessNote,
  wake: Schema.Boolean,
});

export type NoteDelivery = typeof NoteDelivery.Type;

export class PiHarnessPort extends Context.Service<
  PiHarnessPort,
  {
    open(spec: ConversationSpec): Effect.Effect<void, HarnessFailed>;
    fork(
      from: ForkPoint,
      spec: ConversationSpec
    ): Effect.Effect<void, HarnessFailed>;
    setModel(choice: ModelChoice): Effect.Effect<void, HarnessFailed>;
    setPermissions(
      choice: PermissionsChoice
    ): Effect.Effect<void, HarnessFailed>;
    setToolSwitches(
      choice: ToolSwitchesChoice
    ): Effect.Effect<void, HarnessFailed>;
    rebindRole(rebind: RoleRebind): Effect.Effect<void, HarnessFailed>;
    submitTurn(request: TurnRequest): Effect.Effect<void, HarnessFailed>;
    signalApproval(
      request: ApprovalSignalRequest
    ): Effect.Effect<ApprovalSignalOutcome, HarnessFailed>;
    abort(
      threadId: ThreadId,
      scope: AbortScope
    ): Effect.Effect<void, HarnessFailed>;
    deliverNote(delivery: NoteDelivery): Effect.Effect<void, HarnessFailed>;
    readOutcome(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunOutcomeSummary>;
    idleCompactionAt(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<DateTime.Utc>>;
    compactIdle(threadId: ThreadId): Effect.Effect<void, HarnessFailed>;
  }
>()("cairn/domain/Ports/PiHarnessPort") {}

export class AttachmentCleanupPort extends Context.Service<
  AttachmentCleanupPort,
  {
    remove(attachmentId: AttachmentId): Effect.Effect<void>;
  }
>()("cairn/domain/Ports/AttachmentCleanupPort") {}

export const DoneWhenRequest = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  workspace: LocalWorkspace,
  command: Schema.OptionFromNullOr(DoneWhenCommand),
});

export type DoneWhenRequest = typeof DoneWhenRequest.Type;

export class DoneWhenPort extends Context.Service<
  DoneWhenPort,
  {
    check(
      request: DoneWhenRequest
    ): Effect.Effect<Option.Option<DoneWhenCheck>>;
  }
>()("cairn/domain/Ports/DoneWhenPort") {}

export const PeerOperation = Schema.Literals([
  "placement",
  "launch",
  "stop",
  "permissions",
  "settle",
]);

export class PeerDelegationFailed extends Schema.TaggedError<PeerDelegationFailed>()(
  "PeerDelegationFailed",
  {
    brainId: Schema.OptionFromNullOr(BrainId),
    threadId: ThreadId,
    operation: PeerOperation,
    retryable: Schema.Boolean,
  }
) {}

export const PeerLaunch = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  projectId: ProjectId,
  lineage: ThreadLineage,
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: LocalWorkspace,
  permissions: Permissions,
  budget: Budget,
  initialPrompt: Schema.OptionFromNullOr(BriefText),
  doneWhen: Schema.OptionFromNullOr(DoneWhenCommand),
  requestId: RequestId,
});

export type PeerLaunch = typeof PeerLaunch.Type;

export const PeerSettlement = Schema.Struct({
  brainId: BrainId,
  parentThreadId: ThreadId,
  delivery: NoteDelivery,
});

export type PeerSettlement = typeof PeerSettlement.Type;

export class PeerDelegationPort extends Context.Service<
  PeerDelegationPort,
  {
    placementOf(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<BrainId>, PeerDelegationFailed>;
    launch(request: PeerLaunch): Effect.Effect<void, PeerDelegationFailed>;
    stop(
      brainId: BrainId,
      threadId: ThreadId,
      subagents: SubagentStopPolicy
    ): Effect.Effect<void, PeerDelegationFailed>;
    setPermissions(
      brainId: BrainId,
      choice: PermissionsChoice
    ): Effect.Effect<void, PeerDelegationFailed>;
    settle(
      settlement: PeerSettlement
    ): Effect.Effect<void, PeerDelegationFailed>;
  }
>()("cairn/domain/Ports/PeerDelegationPort") {}

export const HandOperation = Schema.Literals([
  "open",
  "begin",
  "stop",
  "permissions",
  "answer",
]);

export class HandFailed extends Schema.TaggedError<HandFailed>()("HandFailed", {
  threadId: ThreadId,
  operation: HandOperation,
  detail: DisplayText,
  retryable: Schema.Boolean,
}) {}

export const HandOpening = Schema.Struct({
  threadId: ThreadId,
  lineage: ThreadLineage,
  role: ThreadRole,
  projectTitle: Schema.OptionFromNullOr(Title),
  place: HandFolder,
  permissions: Permissions,
});

export type HandOpening = typeof HandOpening.Type;

export const HandAssignment = Schema.Struct({
  threadId: ThreadId,
  requestId: RequestId,
  text: BriefText,
});

export type HandAssignment = typeof HandAssignment.Type;

export class HandPort extends Context.Service<
  HandPort,
  {
    open(opening: HandOpening): Effect.Effect<void, HandFailed>;
    begin(assignment: HandAssignment): Effect.Effect<void, HandFailed>;
    stop(threadId: ThreadId): Effect.Effect<void, HandFailed>;
    setPermissions(choice: PermissionsChoice): Effect.Effect<void, HandFailed>;
    answer(
      request: ApprovalSignalRequest
    ): Effect.Effect<ApprovalSignalOutcome, HandFailed>;
    readOutcome(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunOutcomeSummary>;
  }
>()("cairn/domain/Ports/HandPort") {}

export class BridgeStopPort extends Context.Service<
  BridgeStopPort,
  {
    fire(threadId: ThreadId): Effect.Effect<void>;
  }
>()("cairn/domain/Ports/BridgeStopPort") {}

export const PushIntent = Schema.Union([
  Schema.TaggedStruct("ApprovalWaiting", {
    approvalId: ApprovalId,
    threadId: ThreadId,
    kind: ApprovalKind,
    fromChild: Schema.Boolean,
  }),
  Schema.TaggedStruct("RunSettled", {
    threadId: ThreadId,
    runId: RunId,
    outcome: RunOutcome,
  }),
  Schema.TaggedStruct("BudgetLineCrossed", {
    workflowId: WorkflowId,
    threadId: ThreadId,
    line: BudgetLine,
  }),
]);

export type PushIntent = typeof PushIntent.Type;

export const PushDelivery = Schema.Struct({
  dedupeKey: RequestId,
  deviceIds: Schema.Array(DeviceId),
  groupThreadId: ThreadId,
  badge: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  intent: PushIntent,
});

export type PushDelivery = typeof PushDelivery.Type;

export class PushPort extends Context.Service<
  PushPort,
  {
    deliver(delivery: PushDelivery): Effect.Effect<void>;
  }
>()("cairn/domain/Ports/PushPort") {}

export const ModelUnavailableReason = Schema.Literals([
  "not_in_catalog",
  "no_credential",
  "unhealthy",
  "plan_window_closed",
]);

export type ModelUnavailableReason = typeof ModelUnavailableReason.Type;

export const ModelAvailability = Schema.Union([
  Schema.TaggedStruct("Runnable", {}),
  Schema.TaggedStruct("OnPeer", { brainId: BrainId }),
  Schema.TaggedStruct("Unavailable", { reason: ModelUnavailableReason }),
]);

export type ModelAvailability = typeof ModelAvailability.Type;

export const CheckpointRequest = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  workspace: LocalWorkspace,
  turn: CheckpointTurn,
  runId: Schema.OptionFromNullOr(RunId),
  previous: Schema.OptionFromNullOr(CommitId),
});

export type CheckpointRequest = typeof CheckpointRequest.Type;

export const CheckpointUnavailableReason = Schema.Literals([
  "no_folder",
  "not_a_repository",
  "workspace_ignored",
  "on_peer",
]);

export type CheckpointUnavailableReason =
  typeof CheckpointUnavailableReason.Type;

export const CheckpointOutcome = Schema.Union([
  CapturedCheckpoint,
  FailedCheckpoint,
  Schema.TaggedStruct("Unavailable", { reason: CheckpointUnavailableReason }),
]);

export type CheckpointOutcome = typeof CheckpointOutcome.Type;

export class CheckpointPort extends Context.Service<
  CheckpointPort,
  {
    capture(request: CheckpointRequest): Effect.Effect<CheckpointOutcome>;
  }
>()("cairn/domain/Ports/CheckpointPort") {}

export class ModelCatalogPort extends Context.Service<
  ModelCatalogPort,
  {
    check(spec: ModelSpec): Effect.Effect<ModelAvailability>;
  }
>()("cairn/domain/Ports/ModelCatalogPort") {}

export const TitleRequest = Schema.Struct({
  threadId: ThreadId,
  basis: TitleBasis,
  model: Schema.OptionFromNullOr(ModelSpec),
});

export type TitleRequest = typeof TitleRequest.Type;

export class TitlePort extends Context.Service<
  TitlePort,
  {
    generate(request: TitleRequest): Effect.Effect<Option.Option<Title>>;
  }
>()("cairn/domain/Ports/TitlePort") {}

export const JudgeRequest = Schema.Struct({
  threadId: ThreadId,
  judgeRunId: JudgeRunId,
  objective: DisplayText,
  criterion: CriterionSpec,
});

export type JudgeRequest = typeof JudgeRequest.Type;

export class JudgePort extends Context.Service<
  JudgePort,
  {
    run(request: JudgeRequest): Effect.Effect<Verdict>;
  }
>()("cairn/domain/Ports/JudgePort") {}
