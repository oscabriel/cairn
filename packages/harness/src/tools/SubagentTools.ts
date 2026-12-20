import type {
  CapacityFull,
  SlotAlreadyReserved,
} from "@cairn/domain/aggregates/Capacity";
import type {
  CannotSpawnSubagent,
  InvalidBudget,
  InvalidModeCeiling,
  InvalidReadOnlySpawn,
  ModelRequired,
  ReadOnlySpawnReason,
  ThreadArchivedError,
  ThreadExists,
  ThreadNotFound,
  CannotSpawnReason,
} from "@cairn/domain/aggregates/Thread";
import { StopReason } from "@cairn/domain/aggregates/Thread";
import {
  HAND_UNSUPPORTED_TEXT,
  HandReadiness,
  handReadinessText,
  HandUnsupported,
  LOCATIONS_TEXT,
  machineText,
  shownHandTitle,
  threadsText,
} from "@cairn/domain/HandStatus";
import { ApprovalId, BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  Divergence,
  ModelUnavailableReason,
  RequestId,
  SummarySource,
  TypedResult,
} from "@cairn/domain/Ports";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  AskParentDetails,
  AskUserDetails,
  MODELS_TOOL,
  ModelsDetails,
  ModelsFilter,
  REPORT_MAX_ARTIFACTS,
  REPORT_TOOL,
  ReportArtifact,
  ReportDetails,
  ReportSummary,
  SUBAGENT_LOCATIONS_TOOL,
  SUBAGENT_QUEUE_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBMIT_RESULT_TOOL,
  SubmitResultDetails,
  replyOfDetails,
  sendOfDetails,
  spawnOfDetails,
  stopOfDetails,
  SubagentLocationsDetails,
  SubagentHandSide,
  SubagentQueueDetails,
  SubagentReplyDetails,
  SubagentSendDetails,
  SubagentSendMode,
  SubagentSpawnDetails,
  SubagentStatusDetails,
  SubagentStopDetails,
  SubagentWorkspaceChoice,
} from "@cairn/domain/SubagentTools";
import type {
  AskParentStatus,
  AskUserStatus,
  HandLocation,
  SubagentStatusLine,
} from "@cairn/domain/SubagentTools";
import {
  ApprovalKind,
  ApprovalRoute,
  BriefText,
  DisplayText,
  DoneWhenCommand,
  HandName,
  HandPath,
  ModelSpec,
  NonNegativeInt,
  PermissionMode,
  ProviderKind,
  QUESTION_PAYLOAD_MAX_OPTIONS,
  RICH_QUESTIONS_MAX,
  ReportStatus,
  RichQuestions,
  RunActivity,
  ThinkingLevel,
  Title,
  TrimmedNonEmptyString,
  Workspace,
} from "@cairn/domain/Types";
import type {
  HandFolder,
  RichQuestion,
  ThreadRole,
  WorkspaceKind,
} from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  defineExtension,
  GenerationTask,
  hook,
} from "@earendil-works/pi-durable";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Random,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import {
  handActivityText,
  handStandingLines,
  STAY_TEXT,
} from "../hands/HandTexts.ts";
import type { HandStanding } from "../hands/HandTexts.ts";
import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import {
  ApprovalAnswered,
  ApprovalAnsweredSignal,
  approvalIdOf,
  ApprovalRequester,
} from "./ApprovalGate.ts";
import type { UserQuestionRequest } from "./ApprovalGate.ts";
import { attempt } from "./Attempt.ts";
import { errorResult } from "./CodingTools.ts";
import {
  CITE_LINK_TEXT,
  citeText,
  levelRefusedText,
  modelsText,
  threadLinkOf,
} from "./ModelsListing.ts";
import {
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "./SchemaParams.ts";
import {
  changesQueue,
  QUEUE_DESCRIPTION,
  QUEUE_KEY_MEMO,
  QUEUE_RESULT_MEMO,
  QueueAnswer,
  queueAnswerOf,
  QueueArgs,
  queueCommandOf,
  sendRequestIdOf,
} from "./SubagentQueue.ts";
import type {
  QueueSubagentRequest,
  SubagentQueueResult,
} from "./SubagentQueue.ts";
import {
  declaredMessages,
  decideResult,
  freshRequest,
  NO_RESULT_REQUEST,
  NUDGE_TEXT,
  nudgeDue,
  readResultRequest,
  RESULT_MISSING_TEXT,
  RESULT_TOOL_DESCRIPTION,
  resultSchemaProblem,
  ResultToolText,
  runFirstOf,
  writeResultRequest,
} from "./TypedResult.ts";
import type { ResultRequest } from "./TypedResult.ts";

export const SUBAGENT_TOOLS_EXTENSION = "cairn.subagent-tools";

export const SPAWN_KEY_MEMO = "cairn.subagent.spawn.key";

export const SPAWN_RESULT_MEMO = "cairn.subagent.spawn.result";

export const SEND_KEY_MEMO = "cairn.subagent.send.key";

export const SEND_RESULT_MEMO = "cairn.subagent.send.result";

export const STOP_KEY_MEMO = "cairn.subagent.stop.key";

export const STOP_RESULT_MEMO = "cairn.subagent.stop.result";

export const REPLY_KEY_MEMO = "cairn.subagent.reply.key";

export const REPLY_RESULT_MEMO = "cairn.subagent.reply.result";

export const ASK_REQUESTED_MEMO = "cairn.subagent.ask.requested";

export const CHILD_THREAD_PREFIX = "subagent-";

export const STATUS_OUTPUT_LIMIT = 32_000;

export const QUESTION_MAX_LENGTH = 4096;

export const QUESTION_OPTION_MAX_LENGTH = 200;

export const QUESTION_MIN_OPTIONS = 2;

export const QUESTION_MAX_OPTIONS = 6;

export const QUESTION_HEADER_MAX_LENGTH = 40;

export const ASK_USER_REQUESTED_MEMO = "cairn.user.ask.requested";

export const REPLY_MAX_LENGTH = 4096;

export const DELEGATING_ROLES: ReadonlyArray<ThreadRole> = [
  "project",
  "scratch",
];

export const DELEGATED_ROLES: ReadonlyArray<ThreadRole> = [
  "subagent",
  "workflow_node",
];

export const SpawnBudget = Schema.Struct({
  maxListMicros: Schema.Option(NonNegativeInt),
  maxTokens: Schema.Option(NonNegativeInt),
});

export type SpawnBudget = typeof SpawnBudget.Type;

export const HandPlace = Schema.Struct({
  hand: HandName,
  folder: Schema.Option(HandPath),
});

export type HandPlace = typeof HandPlace.Type;

export const SpawnSubagentRequest = Schema.Struct({
  parentThreadId: ThreadId,
  childThreadId: ThreadId,
  commandId: RequestId,
  title: Title,
  task: BriefText,
  model: Schema.Option(ModelSpec),
  workspace: SubagentWorkspaceChoice,
  place: Schema.Option(HandPlace),
  mode: Schema.Option(PermissionMode),
  budget: Schema.Option(SpawnBudget),
  doneWhen: Schema.Option(DoneWhenCommand),
});

export type SpawnSubagentRequest = typeof SpawnSubagentRequest.Type;

export const SendToSubagentRequest = Schema.Struct({
  callerThreadId: ThreadId,
  childThreadId: ThreadId,
  requestId: RequestId,
  message: BriefText,
  mode: SubagentSendMode,
  freshContext: Schema.Boolean,
  model: Schema.Option(ModelSpec),
  outputSchema: Schema.Option(Schema.JsonObject),
});

export type SendToSubagentRequest = typeof SendToSubagentRequest.Type;

export const InspectSubagentRequest = Schema.Struct({
  callerThreadId: ThreadId,
  childThreadId: ThreadId,
  includeOutput: Schema.Boolean,
});

export type InspectSubagentRequest = typeof InspectSubagentRequest.Type;

export const StopSubagentRequest = Schema.Struct({
  callerThreadId: ThreadId,
  childThreadId: ThreadId,
  commandId: RequestId,
  reason: Schema.Option(StopReason),
});

export type StopSubagentRequest = typeof StopSubagentRequest.Type;

export const ReplyToQuestionRequest = Schema.Struct({
  callerThreadId: ThreadId,
  approvalId: ApprovalId,
  commandId: RequestId,
  answer: DisplayText,
});

export type ReplyToQuestionRequest = typeof ReplyToQuestionRequest.Type;

export const AskParentRequest = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  question: DisplayText,
  options: Schema.Array(DisplayText),
  questions: Schema.Option(RichQuestions),
});

export type AskParentRequest = typeof AskParentRequest.Type;

export const QuestionPosted = Schema.Struct({
  route: ApprovalRoute,
});

export type QuestionPosted = typeof QuestionPosted.Type;

export const PendingQuestion = Schema.Struct({
  approvalId: ApprovalId,
  question: DisplayText,
});

export type PendingQuestion = typeof PendingQuestion.Type;

export const SubagentSummary = Schema.Struct({
  threadId: ThreadId,
  title: Schema.Option(Title),
  activity: RunActivity,
  stopRequested: Schema.Boolean,
  archived: Schema.Boolean,
  model: Schema.Option(ModelSpec),
  workspace: Workspace,
  questions: Schema.Array(PendingQuestion),
  approvalsWithUser: NonNegativeInt,
  onHand: Schema.Option(SubagentHandSide),
});

export type SubagentSummary = typeof SubagentSummary.Type;

export const SubagentOutput = Schema.Struct({
  text: Schema.String,
  from: SummarySource,
});

export type SubagentOutput = typeof SubagentOutput.Type;

export const SubagentInspection = Schema.Struct({
  subagent: SubagentSummary,
  output: Schema.Option(SubagentOutput),
  result: Schema.Option(TypedResult),
  resultMissing: Schema.Boolean,
});

export type SubagentInspection = typeof SubagentInspection.Type;

export const ModelChoice = Schema.Struct({
  spec: ModelSpec,
  label: Schema.Option(DisplayText),
  thinkingLevels: Schema.Array(ThinkingLevel),
  favorite: Schema.Boolean,
  peer: Schema.Option(BrainId),
});

export type ModelChoice = typeof ModelChoice.Type;

export const ProviderUnavailableReason = Schema.Literals([
  "not_connected",
  "failing",
  "limited",
  "no_credential",
]);

export type ProviderUnavailableReason = typeof ProviderUnavailableReason.Type;

export const UnavailableProvider = Schema.Struct({
  provider: ProviderKind,
  label: Title,
  reason: ProviderUnavailableReason,
  resetsAt: Schema.Option(Schema.DateTimeUtc),
});

export type UnavailableProvider = typeof UnavailableProvider.Type;

export const ModelListing = Schema.Struct({
  models: Schema.Array(ModelChoice),
  currentModel: Schema.Option(ModelSpec),
  lastUsedModel: Schema.Option(ModelSpec),
  unavailable: Schema.Array(UnavailableProvider),
});

export type ModelListing = typeof ModelListing.Type;

export class SubagentModelUnavailable extends Schema.TaggedError<SubagentModelUnavailable>()(
  "SubagentModelUnavailable",
  { model: ModelSpec, reason: ModelUnavailableReason }
) {}

export class SubagentLevelUnsupported extends Schema.TaggedError<SubagentLevelUnsupported>()(
  "SubagentLevelUnsupported",
  {
    model: ModelSpec,
    level: ThinkingLevel,
    levels: Schema.Array(ThinkingLevel),
  }
) {}

export const WorktreeUnavailableReason = Schema.Literals([
  "not_a_git_checkout",
  "no_base_branch",
]);

export class SubagentModelOnPeer extends Schema.TaggedError<SubagentModelOnPeer>()(
  "SubagentModelOnPeer",
  { model: ModelSpec, brainId: BrainId }
) {}

export class SubagentAwaitsAnswer extends Schema.TaggedError<SubagentAwaitsAnswer>()(
  "SubagentAwaitsAnswer",
  { threadId: ThreadId, question: PendingQuestion, withUser: Schema.Boolean }
) {}

export const SubagentBusyReason = Schema.Literals([
  "fresh_context",
  "output_schema",
]);

export class SubagentBusy extends Schema.TaggedError<SubagentBusy>()(
  "SubagentBusy",
  { threadId: ThreadId, reason: SubagentBusyReason }
) {}

export class SubagentStillStopping extends Schema.TaggedError<SubagentStillStopping>()(
  "SubagentStillStopping",
  { threadId: ThreadId }
) {}

export class SubagentWorktreeUnavailable extends Schema.TaggedError<SubagentWorktreeUnavailable>()(
  "SubagentWorktreeUnavailable",
  { parentThreadId: ThreadId, reason: WorktreeUnavailableReason }
) {}

export const HandRefusal = HandUnsupported.pick([
  "read_only",
  "done_when",
  "model",
  "worktree",
  "budget",
  "output_schema",
]);

export type HandRefusal = typeof HandRefusal.Type;

export class SubagentHandRefused extends Schema.TaggedError<SubagentHandRefused>()(
  "SubagentHandRefused",
  { hand: HandName, reason: HandRefusal }
) {}

export class SubagentHandUnknown extends Schema.TaggedError<SubagentHandUnknown>()(
  "SubagentHandUnknown",
  {
    hand: HandName,
    known: Schema.Array(Schema.Struct({ name: HandName, title: Title })),
  }
) {}

export class SubagentHandFolderUnset extends Schema.TaggedError<SubagentHandFolderUnset>()(
  "SubagentHandFolderUnset",
  { hand: HandName, title: Title, project: Schema.Option(Title) }
) {}

export class SubagentHandNotReady extends Schema.TaggedError<SubagentHandNotReady>()(
  "SubagentHandNotReady",
  {
    hand: HandName,
    title: Title,
    readiness: HandReadiness,
    detail: Schema.Option(DisplayText),
  }
) {}

export const HandFolderProblem = Schema.Literals([
  "missing",
  "not_a_directory",
  "unknown",
]);

export type HandFolderProblem = typeof HandFolderProblem.Type;

export class SubagentHandFolderBad extends Schema.TaggedError<SubagentHandFolderBad>()(
  "SubagentHandFolderBad",
  {
    hand: HandName,
    title: Title,
    folder: HandPath,
    registered: Schema.Boolean,
    problem: HandFolderProblem,
  }
) {}

export class SubagentHandFolderBusy extends Schema.TaggedError<SubagentHandFolderBusy>()(
  "SubagentHandFolderBusy",
  {
    hand: HandName,
    title: Title,
    folder: HandPath,
    titles: Schema.Array(Schema.Option(Title)),
  }
) {}

export const HandSpawnRefused = Schema.Union([
  SubagentHandRefused,
  SubagentHandUnknown,
  SubagentHandFolderUnset,
  SubagentHandNotReady,
  SubagentHandFolderBad,
  SubagentHandFolderBusy,
]);

export type HandSpawnRefused = typeof HandSpawnRefused.Type;

export const HandSendRefusal = Schema.Literals([
  "working",
  "stopping",
  "fresh_context",
  "model",
  "output_schema",
  "read_only",
  "removed",
]);

export type HandSendRefusal = typeof HandSendRefusal.Type;

export class SubagentOnHand extends Schema.TaggedError<SubagentOnHand>()(
  "SubagentOnHand",
  {
    threadId: ThreadId,
    subagent: Schema.Option(Title),
    hand: HandName,
    title: Schema.Option(Title),
    reason: HandSendRefusal,
  }
) {}

export class SubagentNotFound extends Schema.TaggedError<SubagentNotFound>()(
  "SubagentNotFound",
  { threadId: ThreadId }
) {}

export class NotYourSubagent extends Schema.TaggedError<NotYourSubagent>()(
  "NotYourSubagent",
  { threadId: ThreadId, callerThreadId: ThreadId }
) {}

export class SubagentArchived extends Schema.TaggedError<SubagentArchived>()(
  "SubagentArchived",
  { threadId: ThreadId }
) {}

export class QuestionNotFound extends Schema.TaggedError<QuestionNotFound>()(
  "QuestionNotFound",
  { approvalId: ApprovalId }
) {}

export class NotAQuestion extends Schema.TaggedError<NotAQuestion>()(
  "NotAQuestion",
  { approvalId: ApprovalId, kind: ApprovalKind }
) {}

export class QuestionNotYours extends Schema.TaggedError<QuestionNotYours>()(
  "QuestionNotYours",
  { approvalId: ApprovalId, threadId: ThreadId, callerThreadId: ThreadId }
) {}

export const SettledQuestionStatus = Schema.Literals([
  "answered",
  "cancelled",
  "expired",
]);

export class QuestionSettled extends Schema.TaggedError<QuestionSettled>()(
  "QuestionSettled",
  { approvalId: ApprovalId, status: SettledQuestionStatus }
) {}

export class QuestionWithUser extends Schema.TaggedError<QuestionWithUser>()(
  "QuestionWithUser",
  { approvalId: ApprovalId }
) {}

export class ReadOnlyCallerRefused extends Schema.TaggedError<ReadOnlyCallerRefused>()(
  "ReadOnlyCallerRefused",
  { callerThreadId: ThreadId, threadId: ThreadId, mode: PermissionMode }
) {}

export class NoParentThread extends Schema.TaggedError<NoParentThread>()(
  "NoParentThread",
  { threadId: ThreadId }
) {}

export const SubagentOperation = Schema.Literals([
  "spawn",
  "send",
  "list",
  "inspect",
  "stop",
  "reply",
  "ask_parent",
  "list_models",
  "list_locations",
  "queue",
]);

export type SubagentOperation = typeof SubagentOperation.Type;

export class SubagentsUnavailable extends Schema.TaggedError<SubagentsUnavailable>()(
  "SubagentsUnavailable",
  {
    operation: SubagentOperation,
    retryable: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

export type SpawnSubagentError =
  | ThreadNotFound
  | ThreadArchivedError
  | ThreadExists
  | SlotAlreadyReserved
  | CannotSpawnSubagent
  | InvalidModeCeiling
  | InvalidReadOnlySpawn
  | InvalidBudget
  | ModelRequired
  | CapacityFull
  | SubagentModelUnavailable
  | SubagentLevelUnsupported
  | SubagentWorktreeUnavailable
  | SubagentHandRefused
  | SubagentHandUnknown
  | SubagentHandFolderUnset
  | SubagentHandNotReady
  | SubagentHandFolderBad
  | SubagentHandFolderBusy
  | SubagentsUnavailable;

export type SendToSubagentError =
  | SubagentNotFound
  | NotYourSubagent
  | SubagentArchived
  | SubagentAwaitsAnswer
  | SubagentBusy
  | SubagentStillStopping
  | SubagentOnHand
  | SubagentModelUnavailable
  | SubagentModelOnPeer
  | SubagentLevelUnsupported
  | CapacityFull
  | ReadOnlyCallerRefused
  | SubagentsUnavailable;

export type InspectSubagentError =
  | SubagentNotFound
  | NotYourSubagent
  | SubagentsUnavailable;

export type StopSubagentError =
  | SubagentNotFound
  | NotYourSubagent
  | SubagentsUnavailable;

export type ReplyToQuestionError =
  | QuestionNotFound
  | NotAQuestion
  | QuestionNotYours
  | QuestionSettled
  | QuestionWithUser
  | ReadOnlyCallerRefused
  | SubagentsUnavailable;

export type AskParentError = NoParentThread | SubagentsUnavailable;

export type QueueSubagentError =
  | SubagentNotFound
  | NotYourSubagent
  | SubagentArchived
  | CapacityFull
  | ReadOnlyCallerRefused
  | SubagentsUnavailable;

export class SubagentOperations extends Context.Service<
  SubagentOperations,
  {
    spawn(
      request: SpawnSubagentRequest
    ): Effect.Effect<SubagentSpawnDetails, SpawnSubagentError>;
    send(
      request: SendToSubagentRequest
    ): Effect.Effect<SubagentSendDetails, SendToSubagentError>;
    list(
      callerThreadId: ThreadId
    ): Effect.Effect<ReadonlyArray<SubagentSummary>, SubagentsUnavailable>;
    inspect(
      request: InspectSubagentRequest
    ): Effect.Effect<SubagentInspection, InspectSubagentError>;
    stop(
      request: StopSubagentRequest
    ): Effect.Effect<SubagentStopDetails, StopSubagentError>;
    reply(
      request: ReplyToQuestionRequest
    ): Effect.Effect<SubagentReplyDetails, ReplyToQuestionError>;
    askParent(
      request: AskParentRequest
    ): Effect.Effect<QuestionPosted, AskParentError>;
    listModels(
      callerThreadId: ThreadId
    ): Effect.Effect<ModelListing, SubagentsUnavailable>;
    listLocations(
      callerThreadId: ThreadId
    ): Effect.Effect<SubagentLocationsDetails, SubagentsUnavailable>;
    queue(
      request: QueueSubagentRequest
    ): Effect.Effect<SubagentQueueResult, QueueSubagentError>;
  }
>()("cairn/harness/tools/SubagentTools/SubagentOperations") {}

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

const ReplyText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(REPLY_MAX_LENGTH)
);

const QuestionText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(QUESTION_MAX_LENGTH)
);

const OptionText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(QUESTION_OPTION_MAX_LENGTH)
);

const HeaderText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(QUESTION_HEADER_MAX_LENGTH)
);

const RichOptionArgs = Schema.Struct({
  label: trimmed(OptionText, "A short choice, a few words."),
  description: Schema.optionalKey(
    trimmed(QuestionText, "Optional. What this choice means or leads to.")
  ),
});

const distinctLabels = (
  options: ReadonlyArray<{ readonly label: string }>
): boolean | string =>
  new Set(options.map((option) => option.label)).size === options.length ||
  "each choice needs a different label";

const RichQuestionArgs = Schema.Struct({
  header: trimmed(
    HeaderText,
    `A short label for the question, at most ${String(QUESTION_HEADER_MAX_LENGTH)} characters, such as "Scope".`
  ),
  question: trimmed(
    QuestionText,
    "The question, with the context needed to answer it."
  ),
  options: Schema.Array(RichOptionArgs)
    .check(
      Schema.isMinLength(QUESTION_MIN_OPTIONS),
      Schema.isMaxLength(QUESTION_PAYLOAD_MAX_OPTIONS),
      Schema.makeFilter(distinctLabels, { identifier: "DistinctLabels" })
    )
    .annotate({
      description: `${String(QUESTION_MIN_OPTIONS)} to ${String(QUESTION_PAYLOAD_MAX_OPTIONS)} choices, each with a different label.`,
    }),
  multi_select: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional, default false. true when more than one choice may be picked.",
    })
  ),
  allow_custom: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional, default true. false when only the listed choices make sense.",
    })
  ),
});

type RichQuestionArgs = typeof RichQuestionArgs.Type;

const RichQuestionsArgs = Schema.Array(RichQuestionArgs)
  .check(Schema.isMinLength(1), Schema.isMaxLength(RICH_QUESTIONS_MAX))
  .annotate({
    description: `Optional. 1 to ${String(RICH_QUESTIONS_MAX)} related questions shown together on one card, each with its own choices, when one decision has several parts. question then says in one line what they decide; leave options out when you pass these.`,
  });

const richQuestionOf = (args: RichQuestionArgs): RichQuestion => ({
  header: args.header,
  question: args.question,
  options: args.options.map((option) => ({
    label: option.label,
    description: option.description ?? "",
  })),
  multiSelect: args.multi_select ?? false,
  allowCustom: args.allow_custom ?? true,
});

export const richQuestionsOf = (
  questions: ReadonlyArray<RichQuestionArgs> | undefined
): Option.Option<ReadonlyArray<RichQuestion>> =>
  Option.map(Option.fromUndefinedOr(questions), (given) =>
    given.map(richQuestionOf)
  );

const optionsOrQuestions = (args: {
  readonly options?: ReadonlyArray<string>;
  readonly questions?: ReadonlyArray<RichQuestionArgs>;
}): boolean | string =>
  args.options === undefined ||
  args.questions === undefined ||
  "pass options or questions, not both: put the choices on each question's options instead";

const OnlyOptionsOrQuestions = Schema.makeFilter(optionsOrQuestions, {
  identifier: "OptionsOrQuestions",
});

const SUBAGENT_THREAD_ID_TEXT =
  "The subagent's thread id, as subagent_spawn or subagent_status gave it.";

const OUTPUT_SCHEMA_TEXT =
  "Optional. A JSON Schema for a typed result: the subagent must return a value matching it with submit_result, and its settlement note carries that JSON. The root must be one object or type, not a union. Omit it for a report in prose.";

export const ModelsArgs = Schema.Struct({
  filter: Schema.optionalKey(
    trimmed(
      ModelsFilter,
      "Optional. Words to narrow the list; each must appear in a model's spec, label, provider or linked brain, ignoring case and accents."
    )
  ),
});

export type ModelsArgs = typeof ModelsArgs.Type;

export const LocationsArgs = Schema.Struct({});

export const SpawnArgs = Schema.Struct({
  title: trimmed(
    Title,
    "A short name for the work, a few words, shown to the user."
  ),
  task: trimmed(
    BriefText,
    "The whole brief. The subagent sees nothing else of this conversation: give the goal, what to work on, what is known, what done means and what its report must contain."
  ),
  model: Schema.optionalKey(
    trimmed(
      ModelSpec,
      "Optional. An exact spec as models lists it, in the form provider/model, or provider/model:level for a thinking level. Omit it to run on this thread's model."
    )
  ),
  workspace: Schema.optionalKey(
    SubagentWorkspaceChoice.annotate({
      description:
        'Optional, default "project": the project\'s checkout. "worktree" gives the subagent its own git worktree and branch, for when several subagents change files at once.',
    })
  ),
  hand: Schema.optionalKey(
    HandName.annotate({
      description:
        "Optional. The name of a hand, another of the user's machines, to do the work there instead of on this brain. Pass one only when the user or the project's instructions name a machine, such as \"on my Mac\": call subagent_locations and pass the name it lists for that machine. If the work cannot run there, tell the user; never move it to another machine on your own.",
    })
  ),
  hand_folder: Schema.optionalKey(
    HandPath.annotate({
      description:
        "Only with hand. Omit it to work in the folder registered for this project on that machine. Pass the absolute path of another folder there only when the user gave one; it must exist, and one run works in it at a time.",
    })
  ),
  mode: Schema.optionalKey(
    PermissionMode.annotate({
      description:
        'Optional. The subagent\'s permission mode, no wider than this thread\'s. Omit it to use this thread\'s mode. Pass "read-only" to start an investigation, which reads, searches and reports, edits nothing, runs no commands and stays read only for good; it takes workspace "project" and no done_when. Every subagent of a read-only thread is an investigation.',
    })
  ),
  done_when: Schema.optionalKey(
    trimmed(
      DoneWhenCommand,
      "Optional. A shell command Cairn runs in the subagent's workspace when it finishes, such as the project's test command. Its result comes back with the settlement."
    )
  ),
  max_usd: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "Optional. A list-price budget in US dollars; the subagent stops at it. Omit it for the default budget.",
    })
  ),
  max_tokens: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "Optional. A token budget; the subagent stops at it. Omit it for the default budget.",
    })
  ),
  output_schema: Schema.optionalKey(
    Schema.JsonObject.annotate({
      description: OUTPUT_SCHEMA_TEXT,
    })
  ),
});

export type SpawnArgs = typeof SpawnArgs.Type;

export const SendArgs = Schema.Struct({
  thread_id: trimmed(ThreadId, SUBAGENT_THREAD_ID_TEXT),
  message: trimmed(
    BriefText,
    "What to tell it. It sees only its own conversation, so say everything it needs."
  ),
  mode: Schema.optionalKey(
    SubagentSendMode.annotate({
      description:
        'Optional, default "follow_up": read after its current answer, or start it again if it is idle. "steer" reaches a working subagent at its next step. "restart" stops its current work, without waking this thread, and starts it again on this message.',
    })
  ),
  fresh_context: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Optional, default false. true starts it on this message without its earlier conversation, like /clear; it never steers, so a working subagent needs mode "restart".',
    })
  ),
  model: Schema.optionalKey(
    trimmed(
      ModelSpec,
      "Optional. Switch the subagent to this exact spec, as models lists it, before it reads the message. Omit it to keep its model."
    )
  ),
  output_schema: Schema.optionalKey(
    Schema.JsonObject.annotate({
      description: OUTPUT_SCHEMA_TEXT,
    })
  ),
});

export type SendArgs = typeof SendArgs.Type;

export const StatusArgs = Schema.Struct({
  thread_id: Schema.optionalKey(
    trimmed(
      ThreadId,
      "Optional. One subagent's thread id; omit it to list all of this thread's subagents."
    )
  ),
  include_output: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional, default true with thread_id: include its latest report or final message.",
    })
  ),
});

export type StatusArgs = typeof StatusArgs.Type;

export const StopArgs = Schema.Struct({
  thread_id: trimmed(ThreadId, SUBAGENT_THREAD_ID_TEXT),
  reason: Schema.optionalKey(
    trimmed(StopReason, "Optional. A short reason, shown with the stop.")
  ),
});

export type StopArgs = typeof StopArgs.Type;

export const ReplyArgs = Schema.Struct({
  approval_id: trimmed(
    ApprovalId,
    "The question's id, from the question note or subagent_status."
  ),
  answer: trimmed(
    ReplyText,
    "Your answer. The subagent reads it as the result of its question."
  ),
});

export type ReplyArgs = typeof ReplyArgs.Type;

export const AskParentArgs = Schema.Struct({
  question: trimmed(
    QuestionText,
    "One clear question, with the context needed to answer it."
  ),
  options: Schema.optionalKey(
    Schema.Array(trimmed(OptionText, "One short choice."))
      .check(
        Schema.isMinLength(QUESTION_MIN_OPTIONS),
        Schema.isMaxLength(QUESTION_MAX_OPTIONS)
      )
      .annotate({
        description: `Optional. ${String(QUESTION_MIN_OPTIONS)} to ${String(QUESTION_MAX_OPTIONS)} choices when there are a few clear ones.`,
      })
  ),
  questions: Schema.optionalKey(RichQuestionsArgs),
}).check(OnlyOptionsOrQuestions);

export type AskParentArgs = typeof AskParentArgs.Type;

export const AskUserArgs = Schema.Struct({
  question: trimmed(
    QuestionText,
    "One clear question, with the context the user needs to answer it."
  ),
  options: Schema.optionalKey(
    Schema.Array(trimmed(OptionText, "One short choice."))
      .check(
        Schema.isMinLength(QUESTION_MIN_OPTIONS),
        Schema.isMaxLength(QUESTION_PAYLOAD_MAX_OPTIONS)
      )
      .annotate({
        description: `Optional. ${String(QUESTION_MIN_OPTIONS)} to ${String(QUESTION_PAYLOAD_MAX_OPTIONS)} choices when there are a few clear ones; the user can still answer in their own words.`,
      })
  ),
  questions: Schema.optionalKey(RichQuestionsArgs),
  blocking: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional, default true. false to keep working while the user decides: the tool returns at once and their answer arrives later as a note that wakes this thread. Use it only when the work can go on without the answer.",
    })
  ),
}).check(OnlyOptionsOrQuestions);

export type AskUserArgs = typeof AskUserArgs.Type;

export const userQuestionOf = (
  args: AskUserArgs,
  caller: { readonly threadId: ThreadId },
  approvalId: ApprovalId
): UserQuestionRequest => ({
  approvalId,
  threadId: caller.threadId,
  question: args.question,
  options: args.options ?? [],
  questions: richQuestionsOf(args.questions),
  blocking: args.blocking ?? true,
});

export const ReportArgs = Schema.Struct({
  summary: trimmed(
    ReportSummary,
    "What you found or changed, where (files, branch, commits), what you verified and how, and what is still open."
  ),
  status: Schema.optionalKey(
    ReportStatus.annotate({
      description:
        'Optional, default "done". "partial" when only part is done, "blocked" when you could not go on.',
    })
  ),
  artifacts: Schema.optionalKey(
    Schema.Array(trimmed(ReportArtifact, "A file path, branch or commit."))
      .check(Schema.isMaxLength(REPORT_MAX_ARTIFACTS))
      .annotate({
        description:
          "Optional. The key file paths, branches or commits the work produced.",
      })
  ),
});

export type ReportArgs = typeof ReportArgs.Type;

export const SubmitResultArgs = Schema.Struct({
  result: Schema.Json.annotate({
    description:
      "The value your parent asked for, matching the schema it gave.",
  }),
  divergence: Schema.optionalKey(
    trimmed(
      Divergence,
      'Optional, default "None". How your work differs from the brief.'
    )
  ),
});

export type SubmitResultArgs = typeof SubmitResultArgs.Type;

export const MODELS_DESCRIPTION =
  "List the models a subagent can run on now, as exact specs to pass as model to subagent_spawn, with favorites marked and this thread's own model named: at most eight a provider besides favorites, this thread's model and the last used one, so pass filter to find any other. It also names the providers that cannot run a subagent now, and why. Call it when the user names a model or a family of models, and pass the spec it lists exactly. If nothing matches, tell the user; never substitute another model.";

export const SPAWN_DESCRIPTION =
  'Start a subagent: a separate thread, with its own conversation and the same coding tools, that does the work in task and reports back. It returns as soon as the subagent is starting, with its thread id, and does not wait for the work. Tell the user what you started, then end your turn: Cairn wakes this thread with a settlement note when the subagent finishes. Do not poll with subagent_status. Pass output_schema when you need a value of a fixed shape back: the subagent returns it with submit_result, and the settlement note carries the JSON. When the user names a machine, such as "on my Mac", call subagent_locations and pass that machine\'s name as hand: the work then runs there, by the Codex agent logged in on it, in the folder registered for this project there unless you pass hand_folder. That folder is a separate checkout from this brain\'s, and Cairn syncs nothing between them: name in the task everything it needs, as it sees nothing of this brain. Never move work to another machine, or back to this brain, unless the user says so. The user answers what it asks to run. Its note carries its last message and the diff of that folder, and says so when Cairn cannot know how the run ended. Then model, workspace, done_when, budgets, output_schema and mode "read-only" do not apply and are refused.';

export const LOCATIONS_DESCRIPTION =
  "List where a subagent can run: this brain with the project's folder here, and each of the user's other machines, the hands, with its name, the folder registered for this project there, whether it can be used now and what does not work there. Call it when the user names a machine or asks where work can run, and pass the hand's name as hand to subagent_spawn. It only reads. The user adds machines and folders in Settings under Machines; you cannot.";

export const SEND_DESCRIPTION =
  'Send a follow-up message to one of this thread\'s subagents, which keeps its whole conversation unless fresh_context is true: a correction, more detail or a next step. Pass mode "restart" to stop its current work and start it on this message, and model to switch it to another model first. A subagent waiting on its own question takes no message: answer it with subagent_reply. Its next result arrives as a settlement note, like its first; end your turn after sending. Pass output_schema to ask the run this message starts for a typed result, which a working subagent takes only with mode "restart"; without it, a new run owes none and a working one keeps what it owes. A subagent on a hand takes a message only between runs, or with mode "restart", which first waits for that machine to confirm the stop; the message starts a new run there that goes on from its earlier conversation.';

export const STATUS_DESCRIPTION =
  "Show this thread's subagents. Without thread_id, list each with its state, model, workspace and waiting questions. With thread_id, show that subagent and its latest report or final message, with its typed result when it submitted one, for when a settlement note was cut short, or to read a settled result whose note still waits behind this turn: that note then arrives without waking this thread. Do not call it in a loop to wait: settlements arrive on their own.";

export const STOP_DESCRIPTION =
  "Stop one of this thread's subagents when its work is no longer needed or has gone wrong. Its current work ends and it settles as stopped; its thread stays, so subagent_status still shows it.";

export const REPLY_DESCRIPTION =
  "Answer a question one of this thread's subagents asked with ask_parent; it waits until it gets an answer. Only questions can be answered here: a subagent's tool approvals belong to the user. If only the user can decide, ask the user and pass on their answer.";

export const ASK_PARENT_DESCRIPTION =
  "Ask the thread that started you one question, or up to four related ones with questions, when something blocks you that the code and the machine cannot settle. Your run waits until your parent, or the user, answers, and the answer comes back as this tool's result. Do not use it to ask for permission to use a tool.";

export const ASK_USER_DESCRIPTION =
  "Ask the user one question, or up to four related ones with questions, when a choice only they can make blocks the work, instead of asking in your reply and ending your turn. They see it as a card with your choices and can answer in their own words. Your run waits until they answer, and the answer comes back as this tool's result; pass blocking false to keep working instead and hear the answer later as a note. Do not use it to ask for permission to use a tool.";

export const SUBMIT_RESULT_DESCRIPTION = RESULT_TOOL_DESCRIPTION;

export const REPORT_DESCRIPTION =
  "Record your final report for the thread that started you, before you end your turn. Your parent sees this report, not your conversation, so say plainly what failed or was not done. Calling it again replaces the earlier report.";

const encodeSpawn = toJsonValue(SubagentSpawnDetails);
const encodeSend = toJsonValue(SubagentSendDetails);
const encodeStatus = toJsonValue(SubagentStatusDetails);
const encodeStop = toJsonValue(SubagentStopDetails);
const encodeReply = toJsonValue(SubagentReplyDetails);
const encodeAskParent = toJsonValue(AskParentDetails);
const encodeAskUser = toJsonValue(AskUserDetails);
const encodeReport = toJsonValue(ReportDetails);
const encodeSubmitResult = toJsonValue(SubmitResultDetails);
const encodeModels = toJsonValue(ModelsDetails);
const encodeLocations = toJsonValue(SubagentLocationsDetails);
const encodeQueueAnswer = toJsonValue(QueueAnswer);
const encodeQueueDetails = toJsonValue(SubagentQueueDetails);

const decodeQueueAnswer = Schema.decodeUnknownOption(QueueAnswer);

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const json = JSON.stringify;

const ROLE_NAMES: Readonly<Record<ThreadRole, string>> = {
  project: "a project thread",
  scratch: "a scratch thread",
  subagent: "a subagent",
  workflow_node: "a workflow node",
  judge: "a judge",
};

export const UNBOUND_TEXT = (tool: string) =>
  `${tool} works only in a Cairn thread, and this conversation is not bound to one, so it did nothing.`;

export const NO_ROLE_TEXT = (tool: string) =>
  `${tool} needs to know this thread's role, and this conversation does not record one, so it did nothing.`;

export const DELEGATING_REFUSED_TEXT = (tool: string, role: ThreadRole) =>
  role === "judge"
    ? `${tool} is not available to a judge, so it did nothing.`
    : `${tool} is for top-level threads, and this thread is ${ROLE_NAMES[role]}, which cannot start or manage subagents. Do the work yourself, and call ask_parent if something blocks you.`;

export const DELEGATED_REFUSED_TEXT = (tool: string, role: ThreadRole) =>
  role === "judge"
    ? `${tool} is not available to a judge, so it did nothing.`
    : `${tool} is for subagents, and this thread is ${ROLE_NAMES[role]} with no parent. Answer the user in your reply instead.`;

interface Caller {
  readonly threadId: ThreadId;
  readonly role: ThreadRole;
}

const callerOf = (
  tool: string,
  roles: ReadonlyArray<ThreadRole>,
  refused: (tool: string, role: ThreadRole) => string,
  binding: ThreadBinding
): Result.Result<Caller, string> => {
  if (Option.isNone(binding.threadId)) {
    return Result.fail(UNBOUND_TEXT(tool));
  }

  if (Option.isNone(binding.role)) {
    return Result.fail(NO_ROLE_TEXT(tool));
  }

  return roles.includes(binding.role.value)
    ? Result.succeed({
        threadId: binding.threadId.value,
        role: binding.role.value,
      })
    : Result.fail(refused(tool, binding.role.value));
};

const said = (text: string, details: JsonValue): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details,
});

type Answer = Result.Result<ToolExecutionResult, string>;

const refuse = (text: string): Effect.Effect<Result.Result<never, string>> =>
  Effect.succeed(Result.fail(text));

const answered = (result: ToolExecutionResult): Answer =>
  Result.succeed(result);

const mintKey = Effect.map(
  Effect.all([
    Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER),
    Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER),
  ]),
  ([high, low]) =>
    `${high.toString(36).padStart(11, "0")}${low.toString(36).padStart(11, "0")}`
);

const keyOf = async (
  api: ToolExecutionApi,
  runner: DurableRunner,
  memo: string,
  context: ChordContext
): Promise<string> =>
  await api.memo<string>(memo, runner.sync(mintKey), context);

const placeOfArgs = (
  args: SpawnArgs
): Result.Result<Option.Option<HandPlace>, string> => {
  const { hand, hand_folder: folder } = args;

  if (hand === undefined) {
    return folder === undefined
      ? Result.succeed(Option.none())
      : Result.fail(
          refusedHere(
            "hand_folder names a folder on a hand, and no hand was passed, so no subagent was started. Pass the hand's name as hand. Omit hand_folder only for work that was meant for this brain."
          )
        );
  }

  return args.output_schema === undefined
    ? Result.succeed(
        Option.some({ hand, folder: Option.fromUndefinedOr(folder) })
      )
    : Result.fail(refusedHere(HAND_REFUSED_TEXT.output_schema));
};

export const childThreadIdOf = (key: string): ThreadId =>
  ThreadId.make(`${CHILD_THREAD_PREFIX}${key}`);

export const spawnCommandIdOf = (childThreadId: ThreadId): RequestId =>
  RequestId.make(`subagent-spawn:${childThreadId}`);

const nameOf = (threadId: ThreadId, title: Option.Option<string>): string =>
  Option.match(title, {
    onNone: () => threadId,
    onSome: (found) => `${json(found)} (${threadId})`,
  });

const WORKSPACE_WORDS: Readonly<Record<WorkspaceKind, string>> = {
  ProjectCheckout: "the project's checkout",
  GitWorktree: "its own git worktree",
  ScratchDir: "a scratch folder",
  HandFolder: "a folder on a hand",
};

export const placeText = (place: HandFolder): string =>
  `${place.folder} on ${place.hand}`;

const handText = ({
  hand,
  title,
}: {
  readonly hand: HandName;
  readonly title: Title;
}): string => machineText(hand, Option.some(title));

const sidePlaceText = ({ hand, title, folder }: SubagentHandSide): string =>
  `${folder} on ${machineText(hand, title)}`;

const workspaceText = (workspace: Workspace): string => {
  switch (workspace._tag) {
    case "ProjectCheckout": {
      return Option.match(workspace.branch, {
        onNone: () => WORKSPACE_WORDS.ProjectCheckout,
        onSome: (branch) => `the project's checkout on ${branch}`,
      });
    }
    case "GitWorktree": {
      return [
        "a git worktree",
        ...Option.toArray(Option.map(workspace.branch, (b) => `on ${b}`)),
        ...Option.toArray(Option.map(workspace.path, (p) => `at ${p}`)),
      ].join(" ");
    }
    case "ScratchDir": {
      return Option.match(workspace.path, {
        onNone: () => WORKSPACE_WORDS.ScratchDir,
        onSome: (path) => `a scratch folder at ${path}`,
      });
    }
    case "HandFolder": {
      return placeText(workspace);
    }
    default: {
      return workspace satisfies never;
    }
  }
};

const MODEL_UNAVAILABLE_WORDS: Readonly<
  Record<ModelUnavailableReason, string>
> = {
  not_in_catalog: "it is not in the catalog",
  no_credential: "its provider has no usable credential",
  unhealthy: "its provider is failing",
  plan_window_closed: "its plan's usage window is spent",
};

const CANNOT_SPAWN_TEXT: Readonly<Record<CannotSpawnReason, string>> = {
  not_working:
    "This thread can start subagents only while its run is working, so no subagent was started.",
  stop_requested: "This thread is being stopped, so no subagent was started.",
  depth_exceeded:
    "This thread is itself a subagent, and a subagent cannot start subagents of its own. Do the work yourself.",
};

const WORKTREE_TEXT: Readonly<
  Record<typeof WorktreeUnavailableReason.Type, string>
> = {
  not_a_git_checkout:
    'The project\'s folder is not a git checkout, so a subagent cannot have its own worktree. No subagent was started; use workspace "project" instead.',
  no_base_branch:
    'A worktree starts from the commit the project\'s checkout is on, and the checkout has no commit yet. No subagent was started; use workspace "project", or ask the user.',
};

const READ_ONLY_SPAWN_TEXT: Readonly<Record<ReadOnlySpawnReason, string>> = {
  worktree:
    "An investigation, a subagent started read only or under a read-only thread, works in the project's checkout, because preparing a worktree runs the project's setup script. No subagent was started; omit workspace, or pass \"project\".",
  done_when:
    "An investigation, a subagent started read only or under a read-only thread, takes no done_when, because the check is a shell command. No subagent was started; omit done_when, and leave the check to a subagent in a wider mode.",
};

const HAND_REFUSED_TEXT: Readonly<Record<HandRefusal, string>> = {
  read_only:
    "A read-only thread is not supported on a hand yet. No subagent was started; pass a wider mode if this thread has one, or ask the user.",
  done_when:
    "done_when runs on this brain, and the work is in a folder on the hand, so no subagent was started. Omit done_when, and ask in the task for the check and its output.",
  model:
    "The hand's agent runs on the model set up there, so no subagent was started. Omit model.",
  worktree:
    'A hand works in one folder there and makes no worktrees, so no subagent was started. Omit workspace, or pass "project".',
  budget:
    "Cairn cannot hold a hand's agent to a budget, so no subagent was started. Omit max_usd and max_tokens.",
  output_schema:
    "A hand's agent has no submit_result, so no subagent was started. Omit output_schema, and ask for the answer in its last message.",
};

const refusedHere = (...facts: ReadonlyArray<string>): string =>
  [...facts, STAY_TEXT].join(" ");

const titledText = (name: string, shown: string): string =>
  shown === "" || shown === name ? "" : `, titled ${json(shown)}`;

const handUnknownText = (error: SubagentHandUnknown): string =>
  refusedHere(
    `No hand is named ${json(error.hand)}, so no subagent was started.`,
    error.known.length === 0
      ? "This brain has no hands. Tell the user they can add the machine in Settings under Machines."
      : `The hands registered: ${error.known.map(({ name, title }) => `${json(name)}${titledText(name, shownHandTitle(title))}`).join("; ")}. If one of them is the machine the user means, pass its name; otherwise tell the user they can add the machine in Settings under Machines.`
  );

const handFolderUnsetText = (error: SubagentHandFolderUnset): string =>
  refusedHere(
    Option.match(error.project, {
      onNone: () =>
        `This thread has no project, so no folder is registered for it on ${handText(error)}, and no subagent was started. Pass hand_folder if the user gave you a path there; otherwise ask the user for one.`,
      onSome: (project) =>
        `The project ${json(project)} has no folder registered on ${handText(error)}, so no subagent was started. Ask the user to add it in Settings under Machines, or pass hand_folder if the user gave you a path there.`,
    })
  );

const NEXT_STEP_TEXT: Readonly<
  Record<Extract<HandReadiness, { _tag: "Unavailable" }>["reason"], string>
> = {
  unreachable:
    "Tell the user to wake the machine or bring it online, then try again when they say so.",
  untrusted:
    "Tell the user to set up SSH trust on this brain's host; Cairn does not change it.",
  runtime_missing:
    "Tell the user to install it or correct its path in Settings under Machines.",
  agent_missing:
    "Tell the user to install it or correct its path in Settings under Machines.",
  agent_signed_out: "Tell the user to sign Codex in on that machine.",
};

const handNotReadyText = (error: SubagentHandNotReady): string =>
  refusedHere(
    `Cairn checked ${handText(error)} just now, and it is ${handReadinessText(error.readiness)}. No subagent was started.`,
    ...Option.toArray(
      Option.map(error.detail, (detail) => `The check said: ${json(detail)}.`)
    ),
    error.readiness._tag === "Unavailable"
      ? NEXT_STEP_TEXT[error.readiness.reason]
      : "Try once more; if it fails again, tell the user."
  );

const FOLDER_PROBLEM_TEXT: Readonly<Record<HandFolderProblem, string>> = {
  missing: "does not exist there",
  not_a_directory: "is not a folder there",
  unknown: "could not be checked",
};

const handFolderBadText = (error: SubagentHandFolderBad): string =>
  refusedHere(
    `The folder ${json(error.folder)} on ${handText(error)} ${FOLDER_PROBLEM_TEXT[error.problem]}, so no subagent was started.`,
    error.registered
      ? "It is the folder registered for this project. Tell the user to correct it in Settings under Machines."
      : "Check the path with the user, or omit hand_folder to use the folder registered for this project."
  );

const handFolderBusyText = (error: SubagentHandFolderBusy): string =>
  refusedHere(
    `Work is starting or going on already in ${json(error.folder)} on ${handText(error)}, in ${threadsText(error.titles)}, and a hand runs one at a time in a folder, so no subagent was started.`,
    "Start this one there once that work has settled, or pass hand_folder if the user gave you another folder there."
  );

export const handSpawnRefusedText = (error: HandSpawnRefused): string => {
  switch (error._tag) {
    case "SubagentHandRefused": {
      return refusedHere(HAND_REFUSED_TEXT[error.reason]);
    }
    case "SubagentHandUnknown": {
      return handUnknownText(error);
    }
    case "SubagentHandFolderUnset": {
      return handFolderUnsetText(error);
    }
    case "SubagentHandNotReady": {
      return handNotReadyText(error);
    }
    case "SubagentHandFolderBad": {
      return handFolderBadText(error);
    }
    case "SubagentHandFolderBusy": {
      return handFolderBusyText(error);
    }
    default: {
      return error satisfies never;
    }
  }
};

const refuseHandSpawn = (error: HandSpawnRefused) =>
  refuse(handSpawnRefusedText(error));

const folderText = ({ folder }: HandLocation): string =>
  Option.match(folder, {
    onNone: () =>
      "no folder is registered for this project there, so ask the user to add it in Settings under Machines, or pass hand_folder if the user gave you a path",
    onSome: (found) =>
      [
        `this project's folder there is ${found.folder}`,
        found.isGit
          ? Option.match(found.branch, {
              onNone: () => " (a git checkout)",
              onSome: (branch) =>
                ` (a git checkout, on ${branch} when it was registered)`,
            })
          : " (not a git checkout)",
      ].join(""),
  });

const locationText = (location: HandLocation): string => {
  const { status, readiness } = location;

  return [
    `- ${handText({ hand: location.name, title: location.title })}, hand ${json(location.name)}: ${folderText(location)}.`,
    `It is ${handReadinessText(readiness)}.`,
    ...Option.toArray(
      Option.map(status.detail, (detail) => `The check said: ${json(detail)}.`)
    ),
    `Reach: ${status.reach}. Codex: ${[status.agent.state.replace("_", " "), ...Option.toArray(status.agent.version)].join(", ")}.`,
    Option.match(status.checkedAt, {
      onNone: () => "Never checked.",
      onSome: (at) => `Checked ${DateTime.formatIso(at)}.`,
    }),
  ].join(" ");
};

export const locationsText = ({
  here,
  hands,
}: SubagentLocationsDetails): string =>
  [
    `- This brain${Option.match(here.name, { onNone: () => "", onSome: (name) => `, ${json(name)}` })}: ${Option.match(here.root, { onNone: () => "this thread has no project folder, so a subagent here works in a scratch folder", onSome: (root) => `the project's folder is ${root}` })}. Omit hand to run here.`,
    ...hands.map(locationText),
    "",
    ...(hands.length === 0
      ? [
          "No other machine is registered. The user can add one in Settings under Machines.",
        ]
      : [
          `Not supported on a hand yet: ${HAND_UNSUPPORTED_TEXT.join(", ")}.`,
          LOCATIONS_TEXT,
          `To run on a hand, pass its name as hand to subagent_spawn. ${STAY_TEXT}`,
        ]),
  ].join("\n");

const HAND_SEND_TEXT: Readonly<Record<HandSendRefusal, string>> = {
  working:
    'is working, and its agent takes no message during a run. Send again once it settles, or with mode "restart" to stop its current work first.',
  stopping:
    "was asked to stop, and its machine has not confirmed that yet, so its agent may still be working. Send again once it settles.",
  fresh_context:
    "keeps one conversation on its hand. Omit fresh_context, or start a new subagent on the same hand.",
  model: "runs on the model set up on its hand. Omit model.",
  output_schema:
    "has no submit_result on its hand. Omit output_schema, and ask for the answer in its last message.",
  read_only:
    "is read only now, which is not supported on a hand yet, so no run starts there. Ask the user to widen its mode.",
  removed:
    "works on a machine that was removed from this brain, so no run can start there. Tell the user: they can register that machine again under the same name in Settings under Machines.",
};

export const onHandText = (error: SubagentOnHand): string =>
  refusedHere(
    `Nothing was sent: ${Option.match(error.subagent, { onNone: () => "the subagent", onSome: (title) => `subagent ${json(title)}` })}, on ${machineText(error.hand, error.title)}, ${HAND_SEND_TEXT[error.reason]}`
  );

export const readOnlyCallerText = (
  error: ReadOnlyCallerRefused,
  outcome: string
): string =>
  `This thread is read only, so it cannot direct subagent ${error.threadId}, which runs in mode ${json(error.mode)} and could change the project. ${outcome} This thread can still list, read, stop and withdraw from it; ask the user to widen this thread's mode for work that changes the project.`;

const OPERATION_WORDS: Readonly<Record<SubagentOperation, string>> = {
  spawn: "start the subagent",
  send: "send the message",
  list: "list this thread's subagents",
  inspect: "read the subagent's state",
  stop: "stop the subagent",
  reply: "deliver the answer",
  ask_parent: "pass your question on",
  list_models: "list the models",
  list_locations: "list where subagents can run",
  queue: "reach the subagent's queue",
};

export const unavailableText = (error: SubagentsUnavailable): string =>
  `Cairn could not ${OPERATION_WORDS[error.operation]} just now. ${error.retryable ? "Try once more; if it fails again, tell the user." : "Tell the user."}`;

const notFoundText = (threadId: ThreadId): string =>
  `No thread ${threadId} exists on this brain. Call subagent_status for the ids of this thread's subagents.`;

const notYoursText = (threadId: ThreadId): string =>
  `Thread ${threadId} is not one of this thread's subagents, so it was left alone. Call subagent_status for the ids of this thread's subagents.`;

const capacityText = (error: CapacityFull, what: string): string =>
  `All ${String(error.maxSlots)} subagent slots are in use, so ${what}. Wait for a settlement, or stop a subagent with subagent_stop, then try again.`;

const spawnPlaceText = (
  place: HandFolder,
  title: Option.Option<Title>
): string => `${place.folder} on ${machineText(place.hand, title)}`;

export const spawnText = (details: SubagentSpawnDetails): string =>
  [
    details.status === "already_started"
      ? `Subagent ${nameOf(details.childThreadId, Option.some(details.title))} was already started by this call`
      : `Started subagent ${nameOf(details.childThreadId, Option.some(details.title))}`,
    ...Option.toArray(Option.map(details.model, (model) => ` on ${model}`)),
    ` in ${Option.match(details.place, { onNone: () => WORKSPACE_WORDS[details.workspaceKind], onSome: (place) => spawnPlaceText(place, details.handTitle) })}, in mode ${details.mode}.`,
    ...(Option.isSome(details.place)
      ? [
          " That folder is a separate checkout from this brain's, and Cairn does not sync them.",
        ]
      : []),
    " It reports back with a settlement note when it finishes. Tell the user what you started, then end your turn; do not poll with subagent_status.",
    ` ${citeText(details.childThreadId, Option.some(details.title))}`,
  ].join("");

const SEND_WORDS: Readonly<Record<SubagentSendDetails["delivery"], string>> = {
  started: "it started working on it",
  queued: "it reads it after its current answer",
  steered: "it reads it at its next step",
  restarted:
    "its earlier work was stopped without waking this thread, and it started working on this message",
};

const sendSetupText = (details: SubagentSendDetails): string =>
  [
    ...Option.toArray(Option.map(details.model, (model) => ` on ${model}`)),
    ...(details.freshContext ? [" without its earlier conversation"] : []),
  ].join("");

export const sendText = (details: SubagentSendDetails): string =>
  `Sent to subagent ${nameOf(details.childThreadId, details.title)}${sendSetupText(details)}${Option.match(details.onHand, { onNone: () => "", onSome: (side) => `, in ${sidePlaceText(side)}` })}; ${SEND_WORDS[details.delivery]}.${standingLines(
    details.onHand
  )
    .map((line) => ` ${line}`)
    .join(
      ""
    )} Its next result arrives as a settlement note. ${citeText(details.childThreadId, details.title)}`;

export const awaitsAnswerText = (error: SubagentAwaitsAnswer): string =>
  [
    `Nothing was sent: subagent ${error.threadId} is waiting on its question (approval_id ${error.question.approvalId}), and a message cannot reach it until it is answered.`,
    ` The question: ${error.question.question}\n`,
    error.withUser
      ? "The question has gone to the user, who answers it in the subagent's thread; tell the user it waits for them, and never answer it yourself."
      : `Answer it with subagent_reply and approval_id ${error.question.approvalId} only when the answer follows from the user's instructions; otherwise ask the user. Never guess an answer.`,
    ' To drop the question and give it new work, send again with mode "restart".',
  ].join("");

const BUSY_WORDS: Readonly<Record<SubagentBusy["reason"], string>> = {
  fresh_context:
    'fresh_context starts a new conversation only between runs. Send again with mode "restart" to stop its current work first, or without fresh_context to keep its conversation.',
  output_schema:
    'a typed result is asked of a whole run, so output_schema reaches it only between runs. Send again once it settles, with mode "restart" to stop its current work first, or without output_schema to add to the run it owes.',
};

export const busyText = (error: SubagentBusy): string =>
  `Nothing was sent: subagent ${error.threadId} is working, and ${BUSY_WORDS[error.reason]}`;

export const stillStoppingText = (threadId: ThreadId): string =>
  `Subagent ${threadId} was asked to stop but has not stopped yet, so the message was not sent. Send it again with mode "follow_up" in a moment.`;

export const sendLevelText = (error: SubagentLevelUnsupported): string =>
  error.levels.length === 0
    ? `Model ${error.model} names thinking level ${json(error.level)}, and its model takes none. Nothing was sent and its model was not changed. Pass the spec without :${error.level}.`
    : `Model ${error.model} names thinking level ${json(error.level)}, but its levels are ${error.levels.join(", ")}. Nothing was sent and its model was not changed. Pass one of those levels, or the spec without a level for its default.`;

export const sendModelText = (model: ModelSpec, reason: string): string =>
  `Model ${model} cannot run this subagent now: ${reason}. Nothing was sent and its model was not changed. Call models for the specs available, and tell the user if the one they asked for is not there; never substitute another.`;

const stopPlaceText = (details: SubagentStopDetails): string =>
  Option.match(details.onHand, {
    onNone: () => "",
    onSome: (side) => `, in ${sidePlaceText(side)},`,
  });

const stoppingText = (details: SubagentStopDetails, hand: HandName): string =>
  machineText(
    hand,
    Option.flatMap(details.onHand, ({ title }) => title)
  );

const stopStandingText = (details: SubagentStopDetails): string =>
  standingLines(details.onHand)
    .map((line) => ` ${line}`)
    .join("");

const alreadyAskedText = (details: SubagentStopDetails): string =>
  Option.match(details.hand, {
    onNone: () =>
      `A stop was already requested for subagent ${nameOf(details.childThreadId, details.title)}, and it has not stopped yet, so it was not asked again. It settles as stopped, and its settlement note reaches this thread.`,
    onSome: (hand) =>
      `A stop was already requested for subagent ${nameOf(details.childThreadId, details.title)}${stopPlaceText(details)} and is not confirmed yet, so ${stoppingText(details, hand)} was not asked again. It settles as stopped only once that machine confirms it; if it cannot be reached, its outcome is recorded as unknown.${stopStandingText(details)}`,
  });

const askedToStopText = (details: SubagentStopDetails): string =>
  details.alreadyAsked
    ? alreadyAskedText(details)
    : Option.match(details.hand, {
        onNone: () =>
          `Stopping subagent ${nameOf(details.childThreadId, details.title)}. It settles as stopped, and its settlement note reaches this thread without waking it.`,
        onSome: (hand) =>
          `Asked ${stoppingText(details, hand)} to stop subagent ${nameOf(details.childThreadId, details.title)}${stopPlaceText(details)} and the stop is not confirmed yet. It settles as stopped only once that machine confirms it; if it cannot be reached, its outcome is recorded as unknown.${stopStandingText(details)}`,
      });

export const stopText = (details: SubagentStopDetails): string =>
  `${
    details.alreadyStopped
      ? `Subagent ${nameOf(details.childThreadId, details.title)}${stopPlaceText(details)} was not running, so there was nothing to stop.${stopStandingText(details)}`
      : askedToStopText(details)
  } ${citeText(details.childThreadId, details.title)}`;

export const replyText = (details: SubagentReplyDetails): string =>
  `Answered question ${details.approvalId} from subagent ${details.childThreadId}; it goes on with your answer.`;

const ACTIVITY_WORDS: Readonly<Record<RunActivity, string>> = {
  preparing: "starting",
  idle: "finished, idle",
  working: "working",
  failed: "failed",
  stopped: "stopped",
};

const standingOf = (side: SubagentHandSide): Option.Option<HandStanding> =>
  Option.map(side.standing, (onHand) => ({
    activity: side.activity,
    errorClass: side.errorClass,
    title: side.title,
    onHand,
  }));

const standingLines = (
  side: Option.Option<SubagentHandSide>
): ReadonlyArray<string> =>
  Option.match(Option.flatMap(side, standingOf), {
    onNone: () => [],
    onSome: handStandingLines,
  });

const activityOf = (summary: SubagentSummary): string => {
  const there = Option.flatMap(
    Option.flatMap(summary.onHand, standingOf),
    handActivityText
  );

  if (
    Option.isNone(there) &&
    summary.stopRequested &&
    summary.activity === "working"
  ) {
    return "stopping";
  }

  return `${Option.getOrElse(there, () => ACTIVITY_WORDS[summary.activity])}${summary.archived ? ", archived" : ""}`;
};

const summaryPlaceText = (summary: SubagentSummary): string =>
  Option.match(summary.onHand, {
    onNone: () => workspaceText(summary.workspace),
    onSome: sidePlaceText,
  });

const isActive = (summary: SubagentSummary): boolean =>
  summary.activity === "working" || summary.activity === "preparing";

const statusLineOf = ({
  threadId,
  title,
  onHand,
}: SubagentSummary): SubagentStatusLine => ({
  childThreadId: threadId,
  title,
  onHand,
});

const questionLines = (summary: SubagentSummary): ReadonlyArray<string> =>
  summary.questions.map(
    (question) =>
      `  Question waiting for your answer (approval_id ${question.approvalId}): ${question.question}`
  );

const modelText = (summary: SubagentSummary): string =>
  Option.match(summary.onHand, {
    onNone: () =>
      `model ${Option.getOrElse(summary.model, () => "not chosen yet")}`,
    onSome: ({ model }) =>
      model === undefined
        ? "its model is chosen by that machine's own Codex"
        : `model ${model}, chosen by that machine's own Codex`,
  });

const summaryLines = (summary: SubagentSummary): ReadonlyArray<string> => [
  `- ${nameOf(summary.threadId, summary.title)}: ${activityOf(summary)}; ${modelText(summary)}; ${summaryPlaceText(summary)}.`,
  `  Link: ${threadLinkOf(summary.threadId, summary.title)}`,
  ...standingLines(summary.onHand).map((line) => `  ${line}`),
  ...questionLines(summary),
  ...(summary.approvalsWithUser > 0
    ? [
        `  ${String(summary.approvalsWithUser)} tool approval(s) waiting for the user.`,
      ]
    : []),
];

export const listText = (subagents: ReadonlyArray<SubagentSummary>): string => {
  if (subagents.length === 0) {
    return "This thread has no subagents.";
  }

  const active = subagents.filter(isActive).length;

  return [
    `${String(subagents.length)} subagent(s), ${String(active)} working:`,
    ...subagents.flatMap(summaryLines),
    CITE_LINK_TEXT,
  ].join("\n");
};

const thousands = (count: number): string => count.toLocaleString("en-US");

export const cutOutput = (text: string): string =>
  text.length <= STATUS_OUTPUT_LIMIT
    ? text
    : `${text.slice(0, STATUS_OUTPUT_LIMIT)}\n[Cut at ${thousands(STATUS_OUTPUT_LIMIT)} of ${thousands(text.length)} characters.]`;

const OUTPUT_HEADINGS: Readonly<Record<SubagentOutput["from"], string>> = {
  report: "Its latest report:",
  last_message: "It sent no report; the final message of its last run:",
};

const resultLines = (result: TypedResult): ReadonlyArray<string> => [
  "",
  "Its typed result, as JSON:",
  JSON.stringify(result.value, null, 2),
  `Divergence from the brief: ${result.divergence}`,
];

export const inspectionText = (
  inspection: SubagentInspection,
  includeOutput: boolean
): string =>
  [
    ...summaryLines(inspection.subagent),
    ...(includeOutput
      ? [
          ...Option.match(inspection.result, {
            onNone: () =>
              inspection.resultMissing ? ["", RESULT_MISSING_TEXT] : [],
            onSome: resultLines,
          }),
          ...Option.match(inspection.output, {
            onNone: () => ["", "It has no report or final message yet."],
            onSome: (output) => [
              "",
              OUTPUT_HEADINGS[output.from],
              cutOutput(output.text),
            ],
          }),
        ]
      : []),
  ].join("\n");

const CANCEL_WORDS: Readonly<Record<string, string>> = {
  run_stopped: "your run was stopped",
  thread_archived: "the thread was archived",
  superseded: "a newer question replaced it",
  boot: "the brain restarted",
};

const askStatusOf = (answer: ApprovalAnswered): AskParentStatus => {
  switch (answer.decision) {
    case "answer": {
      return "answered";
    }
    case "decline": {
      return "declined";
    }
    case "expired": {
      return "expired";
    }
    case "cancelled":
    case "accept_once":
    case "accept_for_thread":
    case "read_only": {
      return "cancelled";
    }
    default: {
      return answer.decision satisfies never;
    }
  }
};

const GO_ON_TEXT =
  "Decide from what you know, or report that you are blocked and why.";

const USER_GO_ON_TEXT =
  "Decide from what you know, or tell the user in your reply what blocks you.";

const reasonText = (note: Option.Option<string>): string =>
  Option.match(note, { onNone: () => "", onSome: (text) => `: ${text}` });

const cancelText = (note: Option.Option<string>): string =>
  Option.match(
    Option.flatMap(note, (reason) =>
      Option.fromUndefinedOr(CANCEL_WORDS[reason])
    ),
    { onNone: () => "", onSome: (why) => ` (${why})` }
  );

export const askParentText = (
  status: AskParentStatus,
  note: Option.Option<string>
): string => {
  switch (status) {
    case "answered": {
      return `Answer: ${Option.getOrElse(note, () => "(empty)")}`;
    }
    case "declined": {
      return `Your question was declined${reasonText(note)}. ${GO_ON_TEXT}`;
    }
    case "expired": {
      return `No answer came for your question before it expired. ${GO_ON_TEXT}`;
    }
    case "cancelled": {
      return `Your question was cancelled before anyone answered it${cancelText(note)}. ${GO_ON_TEXT}`;
    }
    default: {
      return status satisfies never;
    }
  }
};

export const askUserText = (
  status: AskParentStatus,
  note: Option.Option<string>
): string => {
  switch (status) {
    case "answered": {
      return `The user answered: ${Option.getOrElse(note, () => "(empty)")}`;
    }
    case "declined": {
      return `The user declined your question${reasonText(note)}. ${USER_GO_ON_TEXT}`;
    }
    case "expired": {
      return `The user did not answer your question before it expired. ${USER_GO_ON_TEXT}`;
    }
    case "cancelled": {
      return `Your question was cancelled before the user answered it${cancelText(note)}. ${USER_GO_ON_TEXT}`;
    }
    default: {
      return status satisfies never;
    }
  }
};

export const ASK_USER_UNBLOCKED_TEXT =
  "The question is on the user's card. Keep working on what does not depend on it; their answer arrives later as a note that wakes this thread. Do not ask it again.";

const unblockedStatus: AskUserStatus = "asked";

export const ASK_USER_REFUSED_TEXT = (tool: string, role: ThreadRole) =>
  role === "judge"
    ? `${tool} is not available to a judge, so it did nothing.`
    : `${tool} is for top-level threads, and this thread is ${ROLE_NAMES[role]}, so nothing was asked. Call ask_parent instead: your parent answers, or passes the question to the user.`;

export const askUserUnavailableText = (retryable: boolean): string =>
  retryable
    ? "Cairn could not put your question to the user just now. Try once more; if it fails again, ask in your reply instead."
    : "Cairn could not put your question to the user, so nothing was asked. Ask in your reply instead.";

interface QuestionOutcome {
  readonly status: AskParentStatus;
  readonly note: Option.Option<string>;
}

const questionOutcome = async (
  api: ToolExecutionApi,
  approvalId: ApprovalId,
  context: ChordContext
): Promise<Option.Option<QuestionOutcome>> => {
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (signal === undefined) {
    return Option.none();
  }

  const answer =
    signal.kind === "expired"
      ? Option.some<ApprovalAnswered>({ decision: "expired", note: null })
      : decodeAnswered(signal.value);

  return Option.some({
    status: Option.match(answer, {
      onNone: (): AskParentStatus => "cancelled",
      onSome: askStatusOf,
    }),
    note: Option.flatMap(answer, (found) => Option.fromNullishOr(found.note)),
  });
};

const parkOnQuestion = (approvalId: ApprovalId): ToolPark => ({
  kind: "sleep",
  signals: [ApprovalAnsweredSignal.key(approvalId)],
});

export const REPORT_RECORDED_TEXT =
  "Report recorded. Your parent receives it when your run ends, so end your turn now unless work remains.";

interface ToolSpec<A> {
  readonly name: string;
  readonly description: string;
  readonly parameters: Schema.Codec<A, unknown>;
  readonly roles: ReadonlyArray<ThreadRole>;
  readonly refused: (tool: string, role: ThreadRole) => string;
  run(
    args: A,
    caller: Caller,
    api: ToolExecutionApi,
    context: ChordContext
  ): Promise<ToolExecutionResult | ToolPark>;
}

const registrationOf = <A>(spec: ToolSpec<A>): ToolRegistration => {
  const decode = toolArgumentsDecoder(spec.name, spec.parameters);

  return {
    name: spec.name,
    description: spec.description,
    parameters: toolParameters(spec.parameters),
    replay: "safe",
    execute: async (args: unknown, api, context) => {
      const binding = await readThreadBinding(api, api.conversationId, context);
      const caller = callerOf(spec.name, spec.roles, spec.refused, binding);

      if (Result.isFailure(caller)) {
        return errorResult(caller.failure);
      }

      const decoded = decode(args);

      if (Result.isFailure(decoded)) {
        return errorResult(decoded.failure.message);
      }

      return await spec.run(decoded.success, caller.success, api, context);
    },
  };
};

const delegating = <A>(
  spec: Omit<ToolSpec<A>, "roles" | "refused">
): ToolRegistration =>
  registrationOf({
    ...spec,
    roles: DELEGATING_ROLES,
    refused: DELEGATING_REFUSED_TEXT,
  });

const delegated = <A>(
  spec: Omit<ToolSpec<A>, "roles" | "refused">
): ToolRegistration =>
  registrationOf({
    ...spec,
    roles: DELEGATED_ROLES,
    refused: DELEGATED_REFUSED_TEXT,
  });

const resultOf = (answer: Answer): ToolExecutionResult =>
  Result.match(answer, {
    onFailure: errorResult,
    onSuccess: (result) => result,
  });

const recalled = async <A>(
  api: ToolExecutionApi,
  memo: string,
  decode: (value: unknown) => Option.Option<A>,
  context: ChordContext
): Promise<Option.Option<A>> =>
  decode(await api.memo<JsonValue>(memo, context));

const queueResultOf = (answer: QueueAnswer): ToolExecutionResult => ({
  ...said(answer.text, encodeQueueDetails(answer.details)),
  ...(answer.failed ? { isError: true } : {}),
});

const requestResult = async (
  api: ToolExecutionApi,
  threadId: ThreadId,
  request: ResultRequest,
  context: ChordContext
): Promise<ResultRequest> =>
  await api.commit(
    async (tx) => await writeResultRequest(tx, threadId, request),
    context
  );

const outputSchemaRefused = (
  schema: Option.Option<Schema.JsonObject>,
  consequence: string
): Option.Option<ToolExecutionResult> =>
  Option.map(Option.flatMap(schema, resultSchemaProblem), (problem) =>
    errorResult(`${problem} ${consequence}`)
  );

const text = (value: string) => [{ type: "text" as const, text: value }];

const budgetOf = (args: SpawnArgs): Option.Option<SpawnBudget> =>
  args.max_usd === undefined && args.max_tokens === undefined
    ? Option.none()
    : Option.some({
        maxListMicros: Option.map(Option.fromUndefinedOr(args.max_usd), (usd) =>
          Math.round(usd * 1_000_000)
        ),
        maxTokens: Option.fromUndefinedOr(args.max_tokens),
      });

export class SubagentTools extends Context.Service<
  SubagentTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/SubagentTools") {
  static readonly layerNoDeps = Layer.effect(
    SubagentTools,
    Effect.gen(function* () {
      const operations = yield* SubagentOperations;
      const requester = yield* ApprovalRequester;
      const runner = yield* durableRunner;

      const models = delegating({
        name: MODELS_TOOL,
        description: MODELS_DESCRIPTION,
        parameters: ModelsArgs,
        run: async (args, caller, _api, context) => {
          const filter = Option.fromUndefinedOr(args.filter);
          const listed = await attempt(
            runner,
            operations.listModels(caller.threadId).pipe(
              Effect.map((listing) => {
                const shown = modelsText(listing, filter);

                return answered(
                  said(
                    shown.text,
                    encodeModels({
                      count: shown.count,
                      currentModel: listing.currentModel,
                      filter,
                    })
                  )
                );
              }),
              Effect.catchTags({
                SubagentsUnavailable: (error) => refuse(unavailableText(error)),
              })
            ),
            context
          );

          return resultOf(listed);
        },
      });

      const locations = delegating({
        name: SUBAGENT_LOCATIONS_TOOL,
        description: LOCATIONS_DESCRIPTION,
        parameters: LocationsArgs,
        run: async (_args, caller, _api, context) => {
          const listed = await attempt(
            runner,
            operations.listLocations(caller.threadId).pipe(
              Effect.map((found) =>
                answered(said(locationsText(found), encodeLocations(found)))
              ),
              Effect.catchTags({
                SubagentsUnavailable: (error) => refuse(unavailableText(error)),
              })
            ),
            context
          );

          return resultOf(listed);
        },
      });

      const spawn = delegating({
        name: SUBAGENT_SPAWN_TOOL,
        description: SPAWN_DESCRIPTION,
        parameters: SpawnArgs,
        run: async (args, caller, api, context) => {
          const known = await recalled(
            api,
            SPAWN_RESULT_MEMO,
            spawnOfDetails,
            context
          );

          if (Option.isSome(known)) {
            return said(spawnText(known.value), encodeSpawn(known.value));
          }

          const outputSchema = Option.fromUndefinedOr(args.output_schema);
          const place = placeOfArgs(args);

          if (Result.isFailure(place)) {
            return errorResult(place.failure);
          }

          const schemaRefused = outputSchemaRefused(
            outputSchema,
            "No subagent was started."
          );

          if (Option.isSome(schemaRefused)) {
            return schemaRefused.value;
          }

          const childThreadId = childThreadIdOf(
            await keyOf(api, runner, SPAWN_KEY_MEMO, context)
          );
          const previous = Option.isSome(outputSchema)
            ? Option.some(
                await requestResult(
                  api,
                  childThreadId,
                  freshRequest(outputSchema),
                  context
                )
              )
            : Option.none<ResultRequest>();
          const outcome = await attempt(
            runner,
            operations
              .spawn({
                parentThreadId: caller.threadId,
                childThreadId,
                commandId: spawnCommandIdOf(childThreadId),
                title: args.title,
                task: args.task,
                model: Option.fromUndefinedOr(args.model),
                workspace: args.workspace ?? "project",
                place: place.success,
                mode: Option.fromUndefinedOr(args.mode),
                budget: budgetOf(args),
                doneWhen: Option.fromUndefinedOr(args.done_when),
              })
              .pipe(
                Effect.map((details) =>
                  Result.succeed<SubagentSpawnDetails>(details)
                ),
                Effect.catchTags({
                  ThreadNotFound: () =>
                    refuse(
                      "Cairn has no record of this thread, so it cannot start subagents."
                    ),
                  ThreadArchivedError: () =>
                    refuse(
                      "This thread is archived, so it cannot start subagents."
                    ),
                  ThreadExists: () =>
                    refuse(
                      `The thread id ${childThreadId} is already taken by another thread, so no subagent was started. Call subagent_spawn again for a new id.`
                    ),
                  SlotAlreadyReserved: () =>
                    refuse(
                      `A slot is already held for ${childThreadId}, so no subagent was started. Call subagent_spawn again for a new id.`
                    ),
                  CannotSpawnSubagent: (error) =>
                    refuse(CANNOT_SPAWN_TEXT[error.reason]),
                  InvalidModeCeiling: (error) =>
                    refuse(
                      error.reason === "above_ceiling"
                        ? `Mode ${json(error.mode)} is wider than this thread's mode ${json(error.ceiling)}, so no subagent was started. Omit mode, or pass ${json(error.ceiling)} or a narrower one.`
                        : `Mode ${json(error.mode)} is not allowed for a subagent here, so none was started. Omit mode, or pass a narrower one.`
                    ),
                  InvalidBudget: () =>
                    refuse(
                      "The budget is not valid, so no subagent was started. Omit max_usd and max_tokens for the default budget, or pass positive numbers."
                    ),
                  ModelRequired: () =>
                    refuse(
                      "No model was named, and neither this thread nor the user's settings has one to fall back on, so no subagent was started. Call models and pass a spec as model."
                    ),
                  CapacityFull: (error) =>
                    refuse(capacityText(error, "no subagent was started")),
                  SubagentLevelUnsupported: (error) =>
                    refuse(
                      levelRefusedText(error.model, error.level, error.levels)
                    ),
                  SubagentModelUnavailable: (error) =>
                    refuse(
                      `Model ${error.model} cannot run a subagent now: ${MODEL_UNAVAILABLE_WORDS[error.reason]}. No subagent was started. Call models for the specs available, and tell the user if the one they asked for is not there; never substitute another.`
                    ),
                  SubagentWorktreeUnavailable: (error) =>
                    refuse(WORKTREE_TEXT[error.reason]),
                  InvalidReadOnlySpawn: (error) =>
                    refuse(READ_ONLY_SPAWN_TEXT[error.reason]),
                  SubagentHandRefused: refuseHandSpawn,
                  SubagentHandUnknown: refuseHandSpawn,
                  SubagentHandFolderUnset: refuseHandSpawn,
                  SubagentHandNotReady: refuseHandSpawn,
                  SubagentHandFolderBad: refuseHandSpawn,
                  SubagentHandFolderBusy: refuseHandSpawn,
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          if (Result.isFailure(outcome)) {
            if (Option.isSome(previous)) {
              await requestResult(api, childThreadId, previous.value, context);
            }

            return errorResult(outcome.failure);
          }

          await api.memo(
            SPAWN_RESULT_MEMO,
            encodeSpawn(outcome.success),
            context
          );

          return said(spawnText(outcome.success), encodeSpawn(outcome.success));
        },
      });

      const send = delegating({
        name: SUBAGENT_SEND_TOOL,
        description: SEND_DESCRIPTION,
        parameters: SendArgs,
        run: async (args, caller, api, context) => {
          const known = await recalled(
            api,
            SEND_RESULT_MEMO,
            sendOfDetails,
            context
          );

          if (Option.isSome(known)) {
            return said(sendText(known.value), encodeSend(known.value));
          }

          const outputSchema = Option.fromUndefinedOr(args.output_schema);
          const schemaRefused = outputSchemaRefused(
            outputSchema,
            "Nothing was sent."
          );

          if (Option.isSome(schemaRefused)) {
            return schemaRefused.value;
          }

          const key = await keyOf(api, runner, SEND_KEY_MEMO, context);
          const outcome = await attempt(
            runner,
            operations
              .send({
                callerThreadId: caller.threadId,
                childThreadId: args.thread_id,
                requestId: sendRequestIdOf(key),
                message: args.message,
                mode: args.mode ?? "follow_up",
                freshContext: args.fresh_context ?? false,
                model: Option.fromUndefinedOr(args.model),
                outputSchema,
              })
              .pipe(
                Effect.map((details) =>
                  Result.succeed<SubagentSendDetails>(details)
                ),
                Effect.catchTags({
                  SubagentNotFound: (error) =>
                    refuse(notFoundText(error.threadId)),
                  NotYourSubagent: (error) =>
                    refuse(notYoursText(error.threadId)),
                  SubagentArchived: (error) =>
                    refuse(
                      `Subagent ${error.threadId} is archived and takes no more messages. Start a new subagent in the same place instead.`
                    ),
                  SubagentAwaitsAnswer: (error) =>
                    refuse(awaitsAnswerText(error)),
                  SubagentBusy: (error) => refuse(busyText(error)),
                  SubagentOnHand: (error) => refuse(onHandText(error)),
                  SubagentStillStopping: (error) =>
                    refuse(stillStoppingText(error.threadId)),
                  SubagentModelUnavailable: (error) =>
                    refuse(
                      sendModelText(
                        error.model,
                        MODEL_UNAVAILABLE_WORDS[error.reason]
                      )
                    ),
                  SubagentModelOnPeer: (error) =>
                    refuse(
                      sendModelText(
                        error.model,
                        `it runs on the peer brain ${error.brainId}, and a subagent keeps the brain it started on`
                      )
                    ),
                  SubagentLevelUnsupported: (error) =>
                    refuse(sendLevelText(error)),
                  ReadOnlyCallerRefused: (error) =>
                    refuse(readOnlyCallerText(error, "Nothing was sent.")),
                  CapacityFull: (error) =>
                    refuse(
                      capacityText(
                        error,
                        `the idle subagent ${args.thread_id} could not be woken and the message was not sent`
                      )
                    ),
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          if (Result.isFailure(outcome)) {
            return errorResult(outcome.failure);
          }

          await api.memo(
            SEND_RESULT_MEMO,
            encodeSend(outcome.success),
            context
          );

          return said(sendText(outcome.success), encodeSend(outcome.success));
        },
      });

      const status = delegating({
        name: SUBAGENT_STATUS_TOOL,
        description: STATUS_DESCRIPTION,
        parameters: StatusArgs,
        run: async (args, caller, _api, context) => {
          if (args.thread_id === undefined) {
            const listed = await attempt(
              runner,
              operations.list(caller.threadId).pipe(
                Effect.map((subagents) =>
                  Result.succeed(
                    said(
                      listText(subagents),
                      encodeStatus({
                        childThreadId: Option.none(),
                        count: subagents.length,
                        activeCount: subagents.filter(isActive).length,
                        children: subagents.map(statusLineOf),
                      })
                    )
                  )
                ),
                Effect.catchTags({
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
              context
            );

            return resultOf(listed);
          }

          const childThreadId = args.thread_id;
          const includeOutput = args.include_output ?? true;
          const inspected = await attempt(
            runner,
            operations
              .inspect({
                callerThreadId: caller.threadId,
                childThreadId,
                includeOutput,
              })
              .pipe(
                Effect.map((inspection) =>
                  Result.succeed(
                    said(
                      inspectionText(inspection, includeOutput),
                      encodeStatus({
                        childThreadId: Option.some(childThreadId),
                        count: 1,
                        activeCount: isActive(inspection.subagent) ? 1 : 0,
                        children: [statusLineOf(inspection.subagent)],
                      })
                    )
                  )
                ),
                Effect.catchTags({
                  SubagentNotFound: (error) =>
                    refuse(notFoundText(error.threadId)),
                  NotYourSubagent: (error) =>
                    refuse(notYoursText(error.threadId)),
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          return resultOf(inspected);
        },
      });

      const stop = delegating({
        name: SUBAGENT_STOP_TOOL,
        description: STOP_DESCRIPTION,
        parameters: StopArgs,
        run: async (args, caller, api, context) => {
          const known = await recalled(
            api,
            STOP_RESULT_MEMO,
            stopOfDetails,
            context
          );

          if (Option.isSome(known)) {
            return said(stopText(known.value), encodeStop(known.value));
          }

          const key = await keyOf(api, runner, STOP_KEY_MEMO, context);
          const outcome = await attempt(
            runner,
            operations
              .stop({
                callerThreadId: caller.threadId,
                childThreadId: args.thread_id,
                commandId: RequestId.make(`subagent-stop:${key}`),
                reason: Option.fromUndefinedOr(args.reason),
              })
              .pipe(
                Effect.map((details) =>
                  Result.succeed<SubagentStopDetails>(details)
                ),
                Effect.catchTags({
                  SubagentNotFound: (error) =>
                    refuse(notFoundText(error.threadId)),
                  NotYourSubagent: (error) =>
                    refuse(notYoursText(error.threadId)),
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          if (Result.isFailure(outcome)) {
            return errorResult(outcome.failure);
          }

          await api.memo(
            STOP_RESULT_MEMO,
            encodeStop(outcome.success),
            context
          );

          return said(stopText(outcome.success), encodeStop(outcome.success));
        },
      });

      const reply = delegating({
        name: SUBAGENT_REPLY_TOOL,
        description: REPLY_DESCRIPTION,
        parameters: ReplyArgs,
        run: async (args, caller, api, context) => {
          const known = await recalled(
            api,
            REPLY_RESULT_MEMO,
            replyOfDetails,
            context
          );

          if (Option.isSome(known)) {
            return said(replyText(known.value), encodeReply(known.value));
          }

          const key = await keyOf(api, runner, REPLY_KEY_MEMO, context);
          const outcome = await attempt(
            runner,
            operations
              .reply({
                callerThreadId: caller.threadId,
                approvalId: args.approval_id,
                commandId: RequestId.make(`subagent-reply:${key}`),
                answer: args.answer,
              })
              .pipe(
                Effect.map((details) =>
                  Result.succeed<SubagentReplyDetails>(details)
                ),
                Effect.catchTags({
                  QuestionNotFound: (error) =>
                    refuse(
                      `No question ${error.approvalId} exists. Its id is in the question note, or in subagent_status.`
                    ),
                  NotAQuestion: (error) =>
                    refuse(
                      error.kind === "tool_gate"
                        ? `${error.approvalId} is a tool approval, and only the user answers those. Nothing was answered.`
                        : `${error.approvalId} is not a subagent's question, so it cannot be answered here. Nothing was answered.`
                    ),
                  QuestionNotYours: (error) =>
                    refuse(
                      `Question ${error.approvalId} comes from ${error.threadId}, which is not one of this thread's subagents. Nothing was answered.`
                    ),
                  ReadOnlyCallerRefused: (error) =>
                    refuse(readOnlyCallerText(error, "Nothing was answered.")),
                  QuestionSettled: (error) =>
                    refuse(
                      error.status === "answered"
                        ? `Question ${error.approvalId} was already answered.`
                        : `Question ${error.approvalId} was ${error.status} and needs no answer now.`
                    ),
                  QuestionWithUser: (error) =>
                    refuse(
                      `Question ${error.approvalId} has gone to the user, so only the user can answer it now.`
                    ),
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          if (Result.isFailure(outcome)) {
            return errorResult(outcome.failure);
          }

          await api.memo(
            REPLY_RESULT_MEMO,
            encodeReply(outcome.success),
            context
          );

          return said(replyText(outcome.success), encodeReply(outcome.success));
        },
      });

      const queue = delegating({
        name: SUBAGENT_QUEUE_TOOL,
        description: QUEUE_DESCRIPTION,
        parameters: QueueArgs,
        run: async (args, caller, api, context) => {
          const known = await recalled(
            api,
            QUEUE_RESULT_MEMO,
            decodeQueueAnswer,
            context
          );

          if (Option.isSome(known)) {
            return queueResultOf(known.value);
          }

          const key =
            args.action === "edit"
              ? await keyOf(api, runner, QUEUE_KEY_MEMO, context)
              : "";
          const command = queueCommandOf(args, sendRequestIdOf(key));

          if (Result.isFailure(command)) {
            return errorResult(command.failure);
          }

          const outcome = await attempt(
            runner,
            operations
              .queue({
                callerThreadId: caller.threadId,
                childThreadId: args.thread_id,
                command: command.success,
              })
              .pipe(
                Effect.map((result) =>
                  Result.succeed(queueAnswerOf(result, command.success))
                ),
                Effect.catchTags({
                  SubagentNotFound: (error) =>
                    refuse(notFoundText(error.threadId)),
                  NotYourSubagent: (error) =>
                    refuse(notYoursText(error.threadId)),
                  SubagentArchived: (error) =>
                    refuse(
                      `Subagent ${error.threadId} is archived and takes no more messages, so nothing was done.`
                    ),
                  CapacityFull: (error) =>
                    refuse(
                      capacityText(
                        error,
                        "the edited message was not sent and the old one stays queued"
                      )
                    ),
                  ReadOnlyCallerRefused: (error) =>
                    refuse(
                      readOnlyCallerText(
                        error,
                        "The queued message was not changed."
                      )
                    ),
                  SubagentsUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );

          if (Result.isFailure(outcome)) {
            return errorResult(outcome.failure);
          }

          if (changesQueue(command.success)) {
            await api.memo(
              QUEUE_RESULT_MEMO,
              encodeQueueAnswer(outcome.success),
              context
            );
          }

          return queueResultOf(outcome.success);
        },
      });

      const askParent = delegated({
        name: ASK_PARENT_TOOL,
        description: ASK_PARENT_DESCRIPTION,
        parameters: AskParentArgs,
        run: async (args, caller, api, context) => {
          const approvalId = approvalIdOf(api.taskId);
          const outcome = await questionOutcome(api, approvalId, context);

          if (Option.isSome(outcome)) {
            const { status: askStatus, note } = outcome.value;

            return said(
              askParentText(askStatus, note),
              encodeAskParent({ approvalId, status: askStatus })
            );
          }

          const requested = await api.memo<string>(ASK_REQUESTED_MEMO, context);

          if (requested === undefined) {
            const posted = await attempt(
              runner,
              operations
                .askParent({
                  threadId: caller.threadId,
                  approvalId,
                  question: args.question,
                  options: args.options ?? [],
                  questions: richQuestionsOf(args.questions),
                })
                .pipe(
                  Effect.map((question) => Result.succeed(question.route)),
                  Effect.catchTags({
                    NoParentThread: () =>
                      refuse(
                        "This thread has no parent to ask, so the question was not sent. Decide from what you know, or report that you are blocked."
                      ),
                    SubagentsUnavailable: (error) =>
                      refuse(unavailableText(error)),
                  })
                ),
              context
            );

            if (Result.isFailure(posted)) {
              return errorResult(posted.failure);
            }

            await api.memo(ASK_REQUESTED_MEMO, posted.success, context);
          }

          return parkOnQuestion(approvalId);
        },
      });

      const askUser = registrationOf({
        name: ASK_USER_TOOL,
        description: ASK_USER_DESCRIPTION,
        parameters: AskUserArgs,
        roles: DELEGATING_ROLES,
        refused: ASK_USER_REFUSED_TEXT,
        run: async (args, caller, api, context) => {
          const approvalId = approvalIdOf(api.taskId);
          const blocking = args.blocking ?? true;
          const outcome = blocking
            ? await questionOutcome(api, approvalId, context)
            : Option.none<QuestionOutcome>();

          if (Option.isSome(outcome)) {
            const { status: askStatus, note } = outcome.value;

            return said(
              askUserText(askStatus, note),
              encodeAskUser({
                approvalId,
                status: askStatus,
                answer: askStatus === "answered" ? note : Option.none(),
              })
            );
          }

          const requested = await api.memo<string>(
            ASK_USER_REQUESTED_MEMO,
            context
          );

          if (requested === undefined) {
            const posted = await attempt(
              runner,
              requester.askUser(userQuestionOf(args, caller, approvalId)).pipe(
                Effect.as(Result.succeed<ApprovalRoute>("user")),
                Effect.catchTags({
                  ApprovalRequestFailed: (error) =>
                    refuse(askUserUnavailableText(error.retryable)),
                })
              ),
              context
            );

            if (Result.isFailure(posted)) {
              return errorResult(posted.failure);
            }

            await api.memo(ASK_USER_REQUESTED_MEMO, posted.success, context);
          }

          if (!blocking) {
            return said(
              ASK_USER_UNBLOCKED_TEXT,
              encodeAskUser({
                approvalId,
                status: unblockedStatus,
                answer: Option.none(),
              })
            );
          }

          return parkOnQuestion(approvalId);
        },
      });

      const report = delegated({
        name: REPORT_TOOL,
        description: REPORT_DESCRIPTION,
        parameters: ReportArgs,
        run: async (args) =>
          await Promise.resolve(
            said(
              REPORT_RECORDED_TEXT,
              encodeReport({
                status: args.status ?? "done",
                summary: args.summary,
                artifacts: args.artifacts ?? [],
              })
            )
          ),
      });

      const submitResult = delegated({
        name: SUBMIT_RESULT_TOOL,
        description: SUBMIT_RESULT_DESCRIPTION,
        parameters: SubmitResultArgs,
        run: async (args, caller, api, context) => {
          if (api.callId.includes("/")) {
            return errorResult(ResultToolText.nested);
          }

          const first = await runFirstOf(api, api.conversationId, context);
          const verdict = await api.commit(
            async (tx) =>
              await decideResult(tx, {
                taskId: api.taskId,
                conversationId: api.conversationId,
                threadId: caller.threadId,
                first,
                submitted: {
                  result: args.result,
                  divergence: args.divergence ?? "None",
                },
              }),
            context
          );

          switch (verdict.kind) {
            case "accepted": {
              return {
                output: text(ResultToolText.accepted),
                details: encodeSubmitResult({
                  result: verdict.result.value,
                  divergence: verdict.result.divergence,
                  attempt: verdict.attempt,
                }),
                control: { terminate: true },
              };
            }
            case "already": {
              return {
                output: text(ResultToolText.already),
                control: { terminate: true },
              };
            }
            case "rejected": {
              return errorResult(
                ResultToolText.rejected(verdict.attempt, verdict.errors)
              );
            }
            case "capped": {
              return errorResult(ResultToolText.capped);
            }
            case "not_asked": {
              return errorResult(ResultToolText.notAsked);
            }
            default: {
              return verdict satisfies never;
            }
          }
        },
      });

      const resultHooks = hook(GenerationTask, {
        beforeRequest: async (request, hookApi, context) => {
          const binding = await readThreadBinding(
            hookApi,
            hookApi.conversationId,
            context
          );

          const asked = Option.isSome(binding.threadId)
            ? await readResultRequest(hookApi, binding.threadId.value, context)
            : NO_RESULT_REQUEST;

          return Option.getOrUndefined(
            Option.map(
              Option.filter(asked.schema, () => !asked.accepted),
              (schema) => ({
                messages: declaredMessages(request.messages, schema),
              })
            )
          );
        },
        onYield: async (_answer, hookApi, context) => {
          const binding = await readThreadBinding(
            hookApi,
            hookApi.conversationId,
            context
          );
          const due =
            Option.isSome(binding.threadId) &&
            Option.exists(binding.role, (role) =>
              DELEGATED_ROLES.includes(role)
            ) &&
            (await nudgeDue(hookApi, binding.threadId.value, context));

          return due
            ? { kind: "continue" as const, continue: NUDGE_TEXT }
            : undefined;
        },
      });

      return SubagentTools.of({
        extension: defineExtension({
          name: SUBAGENT_TOOLS_EXTENSION,
          hooks: [resultHooks],
          tools: [
            models,
            locations,
            spawn,
            send,
            status,
            stop,
            reply,
            queue,
            askParent,
            askUser,
            report,
            submitResult,
          ],
        }),
      });
    })
  );
}
