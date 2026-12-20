import type { Option } from "effect";
import { Effect, Schema } from "effect";

import { HandFolderInfo, HandReadiness, HandStatus } from "./HandStatus.ts";
import { ApprovalId, ThreadId } from "./Ids.ts";
import { PROPOSE_PLAN_TOOL } from "./PlanTools.ts";
import { Divergence } from "./Ports.ts";
import { RunOnHand } from "./RunOnHand.ts";
import {
  HandFolder,
  HandName,
  HandPath,
  ModelSpec,
  NonNegativeInt,
  OptionFromAbsentOrNull,
  PermissionMode,
  PositiveInt,
  ReportStatus,
  RunActivity,
  RunFailureClass,
  SETTLEMENT_INLINE_LIMIT,
  Title,
  TrimmedNonEmptyString,
  WorkspaceKind,
  WorkspacePath,
} from "./Types.ts";

export const MODELS_TOOL = "models";

export const SUBAGENT_LOCATIONS_TOOL = "subagent_locations";

export const SUBAGENT_SPAWN_TOOL = "subagent_spawn";

export const SUBAGENT_SEND_TOOL = "subagent_send";

export const SUBAGENT_STATUS_TOOL = "subagent_status";

export const SUBAGENT_STOP_TOOL = "subagent_stop";

export const SUBAGENT_REPLY_TOOL = "subagent_reply";

export const SUBAGENT_QUEUE_TOOL = "subagent_queue";

export const ASK_PARENT_TOOL = "ask_parent";

export const REPORT_TOOL = "report";

export const SUBMIT_RESULT_TOOL = "submit_result";

export const ASK_USER_TOOL = "ask_user";

export const SCHEDULE_TASK_TOOL = "schedule_task";

export const LIST_SCHEDULED_TASKS_TOOL = "list_scheduled_tasks";

export const UPDATE_SCHEDULED_TASK_TOOL = "update_scheduled_task";

export const DELETE_SCHEDULED_TASK_TOOL = "delete_scheduled_task";

export const RUN_SCHEDULED_TASK_NOW_TOOL = "run_scheduled_task_now";

export const SCHEDULE_TOOLS: ReadonlyArray<string> = [
  SCHEDULE_TASK_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  DELETE_SCHEDULED_TASK_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
];

export const WORKFLOW_PLAN_TOOL = "workflow_plan";

export const WORKFLOW_STATUS_TOOL = "workflow_status";

export const WORKFLOW_TOOLS: ReadonlyArray<string> = [
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
];

export const PROPOSE_GOAL_TOOL = "propose_goal";

export const GOAL_CHECK_TOOL = "goal_check";

export const GOAL_TOOLS: ReadonlyArray<string> = [
  PROPOSE_GOAL_TOOL,
  GOAL_CHECK_TOOL,
];

export const DELEGATING_TOOLS: ReadonlyArray<string> = [
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_QUEUE_TOOL,
  SUBAGENT_LOCATIONS_TOOL,
  MODELS_TOOL,
  ASK_USER_TOOL,
  PROPOSE_PLAN_TOOL,
  ...SCHEDULE_TOOLS,
  ...WORKFLOW_TOOLS,
  ...GOAL_TOOLS,
];

export const DELEGATED_TOOLS: ReadonlyArray<string> = [
  ASK_PARENT_TOOL,
  REPORT_TOOL,
  SUBMIT_RESULT_TOOL,
];

export const SUBAGENT_TOOLS: ReadonlyArray<string> = [
  ...DELEGATING_TOOLS,
  ...DELEGATED_TOOLS,
];

export const REPORT_SUMMARY_MAX_LENGTH = SETTLEMENT_INLINE_LIMIT;

export const REPORT_MAX_ARTIFACTS = 32;

export const MAX_RESULT_ATTEMPTS = 2;

export const RESULT_SCHEMA_MAX_BYTES = 16_384;

export const RESULT_SCHEMA_MAX_DEPTH = 8;

export const SubagentWorkspaceChoice = Schema.Literals(["project", "worktree"]);

export type SubagentWorkspaceChoice = typeof SubagentWorkspaceChoice.Type;

export const SubagentSendMode = Schema.Literals([
  "follow_up",
  "steer",
  "restart",
]);

export type SubagentSendMode = typeof SubagentSendMode.Type;

export const SpawnStatus = Schema.Literals(["starting", "already_started"]);

export type SpawnStatus = typeof SpawnStatus.Type;

export const SendDelivery = Schema.Literals([
  "started",
  "queued",
  "steered",
  "restarted",
]);

export type SendDelivery = typeof SendDelivery.Type;

export const SubagentQueueAction = Schema.Literals([
  "list",
  "read",
  "edit",
  "withdraw",
  "promote",
]);

export type SubagentQueueAction = typeof SubagentQueueAction.Type;

export const SubagentQueueOutcome = Schema.Literals([
  "listed",
  "read",
  "edited",
  "withdrawn",
  "promoted",
  "edit_unsent",
  "not_yours",
  "not_found",
  "already_placed",
  "settled",
  "idle",
]);

export type SubagentQueueOutcome = typeof SubagentQueueOutcome.Type;

export const AskParentStatus = Schema.Literals([
  "answered",
  "declined",
  "cancelled",
  "expired",
]);

export type AskParentStatus = typeof AskParentStatus.Type;

export const ModelsFilter = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200)
);

export const ModelsDetails = Schema.Struct({
  count: NonNegativeInt,
  currentModel: Schema.OptionFromNullOr(ModelSpec),
  filter: Schema.OptionFromNullOr(ModelsFilter),
});

export type ModelsDetails = typeof ModelsDetails.Type;

export const HandLocation = Schema.Struct({
  name: HandName,
  title: Title,
  folder: Schema.OptionFromNullOr(HandFolderInfo),
  status: HandStatus,
  readiness: HandReadiness,
});

export type HandLocation = typeof HandLocation.Type;

export const SubagentLocationsDetails = Schema.Struct({
  here: Schema.Struct({
    name: Schema.OptionFromNullOr(Title),
    root: Schema.OptionFromNullOr(WorkspacePath),
  }),
  hands: Schema.Array(HandLocation),
});

export type SubagentLocationsDetails = typeof SubagentLocationsDetails.Type;

export const SubagentSpawnDetails = Schema.Struct({
  childThreadId: ThreadId,
  title: Title,
  model: OptionFromAbsentOrNull(ModelSpec),
  workspaceKind: WorkspaceKind,
  place: OptionFromAbsentOrNull(HandFolder),
  handTitle: OptionFromAbsentOrNull(Title),
  mode: PermissionMode,
  status: SpawnStatus,
});

export type SubagentSpawnDetails = typeof SubagentSpawnDetails.Type;

export const SubagentHandSide = Schema.Struct({
  hand: HandName,
  title: Schema.OptionFromNullOr(Title),
  folder: HandPath,
  activity: RunActivity,
  errorClass: Schema.OptionFromNullOr(RunFailureClass),
  standing: Schema.OptionFromNullOr(RunOnHand),
  model: Schema.optionalKey(Title),
});

export type SubagentHandSide = typeof SubagentHandSide.Type;

export const SubagentSendDetails = Schema.Struct({
  childThreadId: ThreadId,
  title: Schema.OptionFromNullOr(Title),
  delivery: SendDelivery,
  model: OptionFromAbsentOrNull(ModelSpec),
  freshContext: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
  onHand: OptionFromAbsentOrNull(SubagentHandSide),
});

export type SubagentSendDetails = typeof SubagentSendDetails.Type;

export const SubagentStatusLine = Schema.Struct({
  childThreadId: ThreadId,
  title: Schema.OptionFromNullOr(Title),
  onHand: Schema.OptionFromNullOr(SubagentHandSide),
});

export type SubagentStatusLine = typeof SubagentStatusLine.Type;

export const SubagentStatusDetails = Schema.Struct({
  childThreadId: Schema.OptionFromNullOr(ThreadId),
  count: NonNegativeInt,
  activeCount: NonNegativeInt,
  children: Schema.Array(SubagentStatusLine).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

export type SubagentStatusDetails = typeof SubagentStatusDetails.Type;

export const SubagentStopDetails = Schema.Struct({
  childThreadId: ThreadId,
  title: Schema.OptionFromNullOr(Title),
  alreadyStopped: Schema.Boolean,
  alreadyAsked: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
  hand: OptionFromAbsentOrNull(HandName),
  onHand: OptionFromAbsentOrNull(SubagentHandSide),
});

export type SubagentStopDetails = typeof SubagentStopDetails.Type;

export const SubagentQueueDetails = Schema.Struct({
  childThreadId: ThreadId,
  action: SubagentQueueAction,
  outcome: SubagentQueueOutcome,
  item: Schema.OptionFromNullOr(NonNegativeInt),
  newItem: Schema.OptionFromNullOr(NonNegativeInt),
  queued: NonNegativeInt,
});

export type SubagentQueueDetails = typeof SubagentQueueDetails.Type;

export const SubagentReplyDetails = Schema.Struct({
  approvalId: ApprovalId,
  childThreadId: ThreadId,
});

export type SubagentReplyDetails = typeof SubagentReplyDetails.Type;

export const AskParentDetails = Schema.Struct({
  approvalId: ApprovalId,
  status: AskParentStatus,
});

export type AskParentDetails = typeof AskParentDetails.Type;

export const AskUserStatus = Schema.Literals([
  ...AskParentStatus.literals,
  "asked",
]);

export type AskUserStatus = typeof AskUserStatus.Type;

export const AskUserDetails = Schema.Struct({
  approvalId: ApprovalId,
  status: AskUserStatus,
  answer: OptionFromAbsentOrNull(Schema.String),
});

export type AskUserDetails = typeof AskUserDetails.Type;

export const ReportSummary = TrimmedNonEmptyString.check(
  Schema.isMaxLength(REPORT_SUMMARY_MAX_LENGTH)
);

export const ReportArtifact = TrimmedNonEmptyString.check(
  Schema.isMaxLength(1024)
);

export const ReportDetails = Schema.Struct({
  status: ReportStatus,
  summary: ReportSummary,
  artifacts: Schema.Array(ReportArtifact).check(
    Schema.isMaxLength(REPORT_MAX_ARTIFACTS)
  ),
});

export type ReportDetails = typeof ReportDetails.Type;

export const SubmitResultDetails = Schema.Struct({
  result: Schema.Json,
  divergence: Divergence,
  attempt: PositiveInt,
});

export type SubmitResultDetails = typeof SubmitResultDetails.Type;

const fromJson = <A>(schema: Schema.Codec<A, unknown>) =>
  Schema.decodeUnknownOption(Schema.toCodecJson(schema));

const decodeModelsDetails = fromJson(ModelsDetails);
const decodeLocationsDetails = fromJson(SubagentLocationsDetails);
const decodeSpawnDetails = fromJson(SubagentSpawnDetails);
const decodeSendDetails = fromJson(SubagentSendDetails);
const decodeStatusDetails = fromJson(SubagentStatusDetails);
const decodeStopDetails = fromJson(SubagentStopDetails);
const decodeQueueDetails = fromJson(SubagentQueueDetails);
const decodeReplyDetails = fromJson(SubagentReplyDetails);
const decodeAskParentDetails = fromJson(AskParentDetails);
const decodeAskUserDetails = fromJson(AskUserDetails);
const decodeReportDetails = fromJson(ReportDetails);
const decodeSubmitResultDetails = fromJson(SubmitResultDetails);

export const modelsOfDetails = (
  details: unknown
): Option.Option<ModelsDetails> => decodeModelsDetails(details);

export const locationsOfDetails = (
  details: unknown
): Option.Option<SubagentLocationsDetails> => decodeLocationsDetails(details);

export const spawnOfDetails = (
  details: unknown
): Option.Option<SubagentSpawnDetails> => decodeSpawnDetails(details);

export const sendOfDetails = (
  details: unknown
): Option.Option<SubagentSendDetails> => decodeSendDetails(details);

export const statusOfDetails = (
  details: unknown
): Option.Option<SubagentStatusDetails> => decodeStatusDetails(details);

export const stopOfDetails = (
  details: unknown
): Option.Option<SubagentStopDetails> => decodeStopDetails(details);

export const queueOfDetails = (
  details: unknown
): Option.Option<SubagentQueueDetails> => decodeQueueDetails(details);

export const replyOfDetails = (
  details: unknown
): Option.Option<SubagentReplyDetails> => decodeReplyDetails(details);

export const askParentOfDetails = (
  details: unknown
): Option.Option<AskParentDetails> => decodeAskParentDetails(details);

export const askUserOfDetails = (
  details: unknown
): Option.Option<AskUserDetails> => decodeAskUserDetails(details);

export const reportOfDetails = (
  details: unknown
): Option.Option<ReportDetails> => decodeReportDetails(details);

export const submitResultOfDetails = (
  details: unknown
): Option.Option<SubmitResultDetails> => decodeSubmitResultDetails(details);
