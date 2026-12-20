import * as Domain from "@alchemy.run/domain";
import {
  DateTime,
  Effect,
  Equal,
  Option,
  Schema,
  SchemaTransformation,
} from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  commandThreadAsOrigin,
  commandThreadFrom,
  originForLaunch,
} from "../CommandAccess.ts";
import { ProjectId, RunId, ThreadId } from "../Ids.ts";
import type { PlacedRun } from "../RunOnHand.ts";
import {
  CorrectedEnding,
  correctedOnHand,
  EarlierOutcome,
  endingNotRecorded,
  HandRunCloser,
  HandSettling,
  LostLink,
  placedOnHand,
  RecordedOutcome,
  RunOnHand,
  runOnHand,
  settledOnHand,
} from "../RunOnHand.ts";
import {
  addSpend,
  Budget,
  BriefText,
  BudgetRequest,
  DisplayText,
  DoneWhenCommand,
  isModeWithin,
  isReadOnlyMode,
  isValidBudget,
  LocalWorkspace,
  ModelSpec,
  NonNegativeInt,
  NOTHING_SPENT,
  OptionFromAbsentOrNull,
  PeerOrigin,
  PositiveInt,
  PermissionMode,
  READ_ONLY_MODE,
  Permissions,
  RunActivity,
  RunFailureClass,
  RunOutcome,
  SpendReceipt,
  Spent,
  SubagentStopPolicy,
  ThreadLineage,
  Title,
  TrimmedNonEmptyString,
  Workspace,
} from "../Types.ts";
import type { WorkspaceKind } from "../Types.ts";

export const RunState = Schema.Struct({
  activity: RunActivity,
  runId: Schema.OptionFromNullOr(RunId),
  errorClass: Schema.OptionFromNullOr(RunFailureClass),
  errorDetail: OptionFromAbsentOrNull(DisplayText),
  startedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  endedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  onHand: Schema.optionalKey(RunOnHand),
});

export type RunState = typeof RunState.Type;

export const MAX_AUTO_WAKES_PER_HOUR = 60;

export const AUTO_WAKE_WINDOW_MILLIS = 60 * 60 * 1000;

export const AutoWakeWindow = Schema.Struct({
  startedAt: Schema.DateTimeUtc,
  count: PositiveInt,
});

export type AutoWakeWindow = typeof AutoWakeWindow.Type;

export const STOP_REASON_MAX_LENGTH = 500;

export const StopReason = TrimmedNonEmptyString.check(
  Schema.isMaxLength(STOP_REASON_MAX_LENGTH)
);

export type StopReason = typeof StopReason.Type;

export const AttributedStop = Schema.Struct({
  requestedBy: ThreadId,
  reason: Schema.OptionFromNullOr(StopReason),
});

export type AttributedStop = typeof AttributedStop.Type;

export const ParentStop = Schema.Struct({
  reason: Schema.OptionFromNullOr(StopReason),
});

export type ParentStop = typeof ParentStop.Type;

export const ConversationEntryId = NonNegativeInt.pipe(
  Schema.brand("ConversationEntryId")
);

export type ConversationEntryId = typeof ConversationEntryId.Type;

export const ForkEntry = Schema.Struct({
  entryId: ConversationEntryId,
});

export type ForkEntry = typeof ForkEntry.Type;

export const ForkPoint = Schema.Struct({
  threadId: ThreadId,
  entryId: ConversationEntryId,
});

export type ForkPoint = typeof ForkPoint.Type;

const RetiredInteractionMode = Schema.Literals(["default", "plan"]);

export const SKILL_NAME_MAX_LENGTH = 128;

export const MAX_SWITCHED_OFF_SKILLS = 256;

export const SkillName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SKILL_NAME_MAX_LENGTH)
);

export type SkillName = typeof SkillName.Type;

export const ToolSwitches = Schema.Struct({
  disabledSkills: Schema.Array(SkillName).check(
    Schema.isMaxLength(MAX_SWITCHED_OFF_SKILLS)
  ),
});

export type ToolSwitches = typeof ToolSwitches.Type;

export const ALL_TOOLS_ON: ToolSwitches = { disabledSkills: [] };

export const normalToolSwitches = (switches: ToolSwitches): ToolSwitches => ({
  disabledSkills: [...new Set(switches.disabledSkills)].toSorted(),
});

export const sameToolSwitches = (
  left: ToolSwitches,
  right: ToolSwitches
): boolean =>
  left.disabledSkills.length === right.disabledSkills.length &&
  left.disabledSkills.every(
    (name, index) => right.disabledSkills[index] === name
  );

export const ThreadTitleSource = Schema.Literals([
  "launch",
  "user",
  "generated",
]);

export type ThreadTitleSource = typeof ThreadTitleSource.Type;

export const TitleBasis = Schema.Literals(["first_message", "conversation"]);

export type TitleBasis = typeof TitleBasis.Type;

export const LimitResume = Schema.Struct({
  runId: RunId,
  at: Schema.DateTimeUtc,
});

export type LimitResume = typeof LimitResume.Type;

const CurrentThreadRecord = Schema.TaggedStruct("Thread", {
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  title: Schema.OptionFromNullOr(Title),
  titleSource: OptionFromAbsentOrNull(ThreadTitleSource),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: Workspace,
  origin: PeerOrigin,
  modeCeiling: PermissionMode,
  permissions: Permissions,
  budget: Budget,
  spent: Spent,
  run: RunState,
  launched: Schema.Boolean,
  stopRequested: Schema.Boolean,
  wakeHeld: Schema.Boolean,
  archived: Schema.Boolean,
  deleted: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
  requestedAt: Schema.DateTimeUtc,
  doneWhen: OptionFromAbsentOrNull(DoneWhenCommand),
  autoWakes: OptionFromAbsentOrNull(AutoWakeWindow),
  stop: OptionFromAbsentOrNull(AttributedStop),
  forkFrom: OptionFromAbsentOrNull(ForkPoint),
  heldByPlanMode: OptionFromAbsentOrNull(Permissions),
  limitResume: OptionFromAbsentOrNull(LimitResume),
  toolSwitches: ToolSwitches.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(ALL_TOOLS_ON))
  ),
});

export type ThreadRecord = typeof CurrentThreadRecord.Type;

const heldReadOnly = (thread: ThreadRecord): ThreadRecord =>
  Option.isSome(thread.heldByPlanMode)
    ? thread
    : {
        ...thread,
        permissions: { ...thread.permissions, mode: READ_ONLY_MODE },
        heldByPlanMode: Option.some(thread.permissions),
      };

const releasedFromPlanMode = (thread: ThreadRecord): ThreadRecord =>
  Option.match(thread.heldByPlanMode, {
    onNone: () => thread,
    onSome: (permissions) => ({
      ...thread,
      permissions,
      heldByPlanMode: Option.none(),
    }),
  });

const withPermissions = (
  thread: ThreadRecord,
  permissions: Permissions
): ThreadRecord =>
  Option.isSome(thread.heldByPlanMode)
    ? {
        ...thread,
        permissions: { ...permissions, mode: READ_ONLY_MODE },
        heldByPlanMode: Option.some(permissions),
      }
    : { ...thread, permissions };

const StoredThreadRecord = Schema.Struct({
  ...CurrentThreadRecord.fields,
  interaction: Schema.optionalKey(RetiredInteractionMode),
}).annotate({
  description:
    "A thread as stored or sent by any brain: a record kept while threads had a plan mode carries an interaction. Plan reads as read only, with the permissions it held kept beside it; default, or none, leaves the permissions as they are. The field is never written.",
});

export const ThreadRecord = StoredThreadRecord.pipe(
  Schema.decodeTo(
    Schema.toType(CurrentThreadRecord),
    SchemaTransformation.transform<
      ThreadRecord,
      typeof StoredThreadRecord.Type
    >({
      decode: ({ interaction, ...thread }) =>
        interaction === "plan" ? heldReadOnly(thread) : thread,
      encode: (thread) => thread,
    })
  )
);

export const ThreadState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  ThreadRecord,
]);

export type ThreadState = typeof ThreadState.Type;

export const LaunchSpec = Schema.Struct({
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: LocalWorkspace,
  modeCeiling: PermissionMode,
  permissions: Permissions,
  budget: BudgetRequest,
});

export type LaunchSpec = typeof LaunchSpec.Type;

const absentByDefault = <S extends Schema.Constraint>(schema: S) =>
  OptionFromAbsentOrNull(schema).pipe(
    Schema.withConstructorDefault(Effect.succeedNone)
  );

export const RunReport = Schema.Union([
  Schema.TaggedStruct("Started", { at: Schema.DateTimeUtc }),
  Schema.TaggedStruct("Settled", {
    at: Schema.DateTimeUtc,
    outcome: RunOutcome,
    errorClass: Schema.OptionFromNullOr(RunFailureClass),
    errorDetail: absentByDefault(DisplayText),
    receipt: SpendReceipt,
    continuedBy: OptionFromAbsentOrNull(RunId),
  }),
  Schema.TaggedStruct("SettledOnHand", {
    at: Schema.DateTimeUtc,
    ...RecordedOutcome.fields,
    receipt: SpendReceipt,
    settling: HandSettling,
  }),
]);

export type RunReport = typeof RunReport.Type;

export class LaunchRequested extends Domain.Event("LaunchRequested", {
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: Workspace,
  origin: PeerOrigin,
  modeCeiling: PermissionMode,
  permissions: Permissions,
  budget: Budget,
  initialPrompt: OptionFromAbsentOrNull(BriefText),
  doneWhen: OptionFromAbsentOrNull(DoneWhenCommand),
  forkFrom: absentByDefault(ForkPoint),
}) {}

export class ThreadLaunched extends Domain.Event("ThreadLaunched", {
  workspace: Workspace,
}) {}

export class LaunchRetried extends Domain.Event("LaunchRetried", {}) {}

export class ThreadRenamed extends Domain.Event("ThreadRenamed", {
  title: Title,
  source: ThreadTitleSource.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("user" as const)),
    Schema.withConstructorDefault(Effect.succeed("user" as const))
  ),
}) {}

export class TitleRegenerationRequested extends Domain.Event(
  "TitleRegenerationRequested",
  {}
) {}

export class ModelChanged extends Domain.Event("ModelChanged", {
  model: Schema.OptionFromNullOr(ModelSpec),
}) {}

export class PermissionsChanged extends Domain.Event("PermissionsChanged", {
  permissions: Permissions,
}) {}

export class InteractionModeChanged extends Domain.Event(
  "InteractionModeChanged",
  { interaction: RetiredInteractionMode }
) {}

export class ToolSwitchesChanged extends Domain.Event("ToolSwitchesChanged", {
  toolSwitches: ToolSwitches,
}) {}

export class BudgetUpdated extends Domain.Event("BudgetUpdated", {
  budget: Budget,
}) {}

export class RunStarted extends Domain.Event("RunStarted", {
  runId: RunId,
  at: Schema.DateTimeUtc,
}) {}

export class RunSettled extends Domain.Event("RunSettled", {
  runId: RunId,
  at: Schema.DateTimeUtc,
  outcome: RunOutcome,
  errorClass: Schema.OptionFromNullOr(RunFailureClass),
  errorDetail: absentByDefault(DisplayText),
  receipt: SpendReceipt,
  spentAfter: Spent,
  continuedBy: OptionFromAbsentOrNull(RunId),
  onHand: absentByDefault(HandSettling),
}) {}

export class RunStopping extends Domain.Event("RunStopping", {
  runId: RunId,
}) {}

export class RunLinkLost extends Domain.Event("RunLinkLost", {
  runId: RunId,
  lost: LostLink,
}) {}

export class RunLinkFound extends Domain.Event("RunLinkFound", {
  runId: RunId,
}) {}

export class RunCorrected extends Domain.Event("RunCorrected", {
  runId: RunId,
  at: Schema.DateTimeUtc,
  ...RecordedOutcome.fields,
  ending: CorrectedEnding,
  was: EarlierOutcome,
}) {}

export class HandRunClosed extends Domain.Event("HandRunClosed", {
  runId: RunId,
  by: HandRunCloser,
}) {}

export const endsTurn = (settled: {
  readonly continuedBy: Option.Option<RunId>;
}): boolean => Option.isNone(settled.continuedBy);

export class StopRequested extends Domain.Event("StopRequested", {
  subagents: SubagentStopPolicy,
  reason: absentByDefault(StopReason),
  requestedBy: absentByDefault(ThreadId),
}) {}

export class WakeHeld extends Domain.Event("WakeHeld", {}) {}

export class ThreadArchived extends Domain.Event("ThreadArchived", {}) {}

export class ThreadUnarchived extends Domain.Event("ThreadUnarchived", {}) {}

export class ThreadDeleted extends Domain.Event("ThreadDeleted", {}) {}

export class IdleCompactionDue extends Domain.Event("IdleCompactionDue", {
  afterRunId: RunId,
}) {}

export class LimitResumeRequested extends Domain.Event("LimitResumeRequested", {
  runId: RunId,
}) {}

export class LimitResumeArmed extends Domain.Event("LimitResumeArmed", {
  runId: RunId,
  at: Schema.DateTimeUtc,
}) {}

export class LimitResumeDisarmed extends Domain.Event("LimitResumeDisarmed", {
  runId: RunId,
}) {}

export class LimitResumeDue extends Domain.Event("LimitResumeDue", {
  runId: RunId,
}) {}

export class AutoWakeCounted extends Domain.Event("AutoWakeCounted", {
  window: AutoWakeWindow,
}) {}

export class ThreadExists extends Domain.Rejection(
  "ThreadExists",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class ThreadNotFound extends Domain.Rejection(
  "ThreadNotFound",
  { threadId: ThreadId },
  { httpApiStatus: 404 }
) {}

export class ThreadArchivedError extends Domain.Rejection(
  "ThreadArchivedError",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export const ModeCeilingReason = Schema.Literals([
  "above_ceiling",
  "scratch_full_access",
]);

export class InvalidModeCeiling extends Domain.Rejection(
  "InvalidModeCeiling",
  {
    reason: ModeCeilingReason,
    mode: PermissionMode,
    ceiling: PermissionMode,
  },
  { httpApiStatus: 400 }
) {}

export const ReadOnlySpawnReason = Schema.Literals(["worktree", "done_when"]);

export type ReadOnlySpawnReason = typeof ReadOnlySpawnReason.Type;

export const HandSpawnProblem = Schema.Literals([
  "read_only",
  "done_when",
  "model",
]);

export class InvalidHandSpawn extends Domain.Rejection("InvalidHandSpawn", {
  reason: HandSpawnProblem,
}) {}

export class HandChoosesModel extends Domain.Rejection("HandChoosesModel", {
  threadId: ThreadId,
}) {}

export class InvalidReadOnlySpawn extends Domain.Rejection(
  "InvalidReadOnlySpawn",
  { reason: ReadOnlySpawnReason },
  { httpApiStatus: 400 }
) {}

export class ModelRequired extends Domain.Rejection(
  "ModelRequired",
  { threadId: ThreadId },
  { httpApiStatus: 400 }
) {}

export class InvalidBudget extends Domain.Rejection(
  "InvalidBudget",
  { budget: BudgetRequest },
  { httpApiStatus: 400 }
) {}

export const CannotSpawnReason = Schema.Literals([
  "not_working",
  "stop_requested",
  "depth_exceeded",
]);

export type CannotSpawnReason = typeof CannotSpawnReason.Type;

export class CannotSpawnSubagent extends Domain.Rejection(
  "CannotSpawnSubagent",
  { parentThreadId: ThreadId, reason: CannotSpawnReason },
  { httpApiStatus: 409 }
) {}

export class SubagentAlreadySpawned extends Domain.Rejection(
  "SubagentAlreadySpawned",
  { parentThreadId: ThreadId, childThreadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export const CannotRetryLaunchReason = Schema.Literals([
  "launched",
  "not_failed",
  "has_parent",
]);

export type CannotRetryLaunchReason = typeof CannotRetryLaunchReason.Type;

export class CannotRetryLaunch extends Domain.Rejection(
  "CannotRetryLaunch",
  { threadId: ThreadId, reason: CannotRetryLaunchReason },
  { httpApiStatus: 409 }
) {}

export class ThreadNotLaunched extends Domain.Rejection(
  "ThreadNotLaunched",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class AutoWakeLimitReached extends Domain.Rejection(
  "AutoWakeLimitReached",
  { threadId: ThreadId, window: AutoWakeWindow },
  { httpApiStatus: 409 }
) {}

export class NotUsageLimited extends Domain.Rejection(
  "NotUsageLimited",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class RequestLaunch extends Domain.Command("RequestLaunch", {
  middleware: [AuthMiddleware],
  input: {
    threadId: ThreadId,
    projectId: ProjectId,
    lineage: Schema.OptionFromNullOr(ThreadLineage),
    launch: LaunchSpec,
    initialPrompt: OptionFromAbsentOrNull(BriefText),
    doneWhen: OptionFromAbsentOrNull(DoneWhenCommand),
    forkFrom: absentByDefault(ForkPoint),
  },
  events: [LaunchRequested],
  rejects: [
    ThreadExists,
    InvalidModeCeiling,
    InvalidBudget,
    ModelRequired,
    Forbidden,
  ],
}) {}

export class MarkLaunched extends Domain.Command("MarkLaunched", {
  input: { threadId: ThreadId, workspace: Workspace },
  events: [ThreadLaunched],
  rejects: [ThreadNotFound, ThreadArchivedError],
}) {}

export class RetryLaunch extends Domain.Command("RetryLaunch", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [LaunchRetried],
  rejects: [ThreadNotFound, ThreadArchivedError, CannotRetryLaunch, Forbidden],
}) {}

export class RenameThread extends Domain.Command("RenameThread", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, title: Title },
  events: [ThreadRenamed],
  rejects: [ThreadNotFound, ThreadArchivedError, Forbidden],
}) {}

export class RegenerateTitle extends Domain.Command("RegenerateTitle", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [TitleRegenerationRequested],
  rejects: [ThreadNotFound, ThreadArchivedError, ThreadNotLaunched, Forbidden],
}) {}

export class RecordGeneratedTitle extends Domain.Command(
  "RecordGeneratedTitle",
  {
    input: {
      threadId: ThreadId,
      title: Title,
      basis: TitleBasis,
      replacing: Schema.OptionFromNullOr(Title),
    },
    events: [ThreadRenamed],
    rejects: [ThreadNotFound, ThreadArchivedError],
  }
) {}

export class SetModel extends Domain.Command("SetModel", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, model: ModelSpec },
  events: [ModelChanged],
  rejects: [ThreadNotFound, ThreadArchivedError, HandChoosesModel, Forbidden],
}) {}

export class SetPermissions extends Domain.Command("SetPermissions", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, permissions: Permissions },
  events: [PermissionsChanged, InteractionModeChanged],
  rejects: [ThreadNotFound, ThreadArchivedError, InvalidModeCeiling, Forbidden],
}) {}

export class SetInteractionMode extends Domain.Command(
  "SetInteractionMode",
  {
    middleware: [AuthMiddleware],
    input: { threadId: ThreadId, interaction: RetiredInteractionMode },
    events: [PermissionsChanged],
    rejects: [ThreadNotFound, ThreadArchivedError, Forbidden],
  },
  {
    description:
      "Retired: kept only for a linked peer brain on an older version, which still sends a plan mode change for a thread it placed here. Plan makes the thread read only, even while it is still preparing; default is accepted and changes nothing, so it never widens a thread. Refused to every caller but the peer brain the thread came from. Nothing in Cairn sends it: use SetPermissions to change a thread's mode.",
  }
) {}

export class SetToolSwitches extends Domain.Command("SetToolSwitches", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, toolSwitches: ToolSwitches },
  events: [ToolSwitchesChanged],
  rejects: [ThreadNotFound, ThreadArchivedError, ThreadNotLaunched, Forbidden],
}) {}

export class SetBudget extends Domain.Command("SetBudget", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, budget: BudgetRequest },
  events: [BudgetUpdated],
  rejects: [ThreadNotFound, ThreadArchivedError, InvalidBudget, Forbidden],
}) {}

export class RecordRunState extends Domain.Command("RecordRunState", {
  input: { threadId: ThreadId, runId: RunId, report: RunReport },
  events: [RunStarted, RunSettled],
  rejects: [ThreadNotFound],
}) {}

export class RecordHandStop extends Domain.Command(
  "RecordHandStop",
  {
    input: { threadId: ThreadId, runId: RunId },
    events: [RunStopping],
    rejects: [ThreadNotFound],
  },
  {
    description:
      "Record that the brain is stopping an open run on a hand for a reason nobody sent a stop for, such as its thread becoming read only. It says nothing about whether the hand has stopped.",
  }
) {}

export class RecordHandLink extends Domain.Command(
  "RecordHandLink",
  {
    input: {
      threadId: ThreadId,
      runId: RunId,
      lost: Schema.OptionFromNullOr(LostLink),
    },
    events: [RunLinkLost, RunLinkFound],
    rejects: [ThreadNotFound],
  },
  {
    description:
      "Record that the brain lost its link to the hand an open run is on, or heard from that hand again. Repeating what is recorded, or naming a run that is not open, changes nothing.",
  }
) {}

export const HandCorrection = Schema.Struct({
  ...RecordedOutcome.fields,
  ending: CorrectedEnding,
  was: EarlierOutcome,
});

export type HandCorrection = typeof HandCorrection.Type;

export class CloseHandRun extends Domain.Command(
  "CloseHandRun",
  {
    input: {
      threadId: ThreadId,
      runId: RunId,
      at: Schema.DateTimeUtc,
      by: HandRunCloser,
      correction: Schema.OptionFromNullOr(HandCorrection),
    },
    events: [RunCorrected, HandRunClosed],
    rejects: [ThreadNotFound],
  },
  {
    description:
      "Close a run that settled before its hand confirmed the end: the hand has now said how it ended, or the hand was removed and is not asked any more. When the hand says something else than what was recorded, the run's outcome is corrected. Nothing is run again and no spend is added.",
  }
) {}

export class RequestStop extends Domain.Command("RequestStop", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId, subagents: SubagentStopPolicy },
  events: [StopRequested, WakeHeld],
  rejects: [ThreadNotFound, ThreadArchivedError, Forbidden],
}) {}

export class RequestSubagentStop extends Domain.Command("RequestSubagentStop", {
  input: {
    threadId: ThreadId,
    parentThreadId: ThreadId,
    reason: OptionFromAbsentOrNull(StopReason),
  },
  events: [StopRequested, WakeHeld],
  rejects: [ThreadNotFound, ThreadArchivedError],
}) {}

export class ArchiveThread extends Domain.Command("ArchiveThread", {
  input: { threadId: ThreadId },
  events: [StopRequested, WakeHeld, ThreadArchived],
  rejects: [ThreadNotFound],
}) {}

export class UnarchiveThread extends Domain.Command("UnarchiveThread", {
  input: { threadId: ThreadId },
  events: [ThreadUnarchived],
  rejects: [ThreadNotFound],
}) {}

export class DeleteChildThread extends Domain.Command("DeleteChildThread", {
  input: { threadId: ThreadId },
  events: [StopRequested, WakeHeld, ThreadDeleted],
  rejects: [ThreadNotFound],
}) {}

export class CompactWhenIdle extends Domain.Command("CompactWhenIdle", {
  input: { threadId: ThreadId, afterRunId: RunId },
  events: [IdleCompactionDue],
}) {}

export class ArmLimitResume extends Domain.Command("ArmLimitResume", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [LimitResumeRequested],
  rejects: [ThreadNotFound, ThreadArchivedError, NotUsageLimited, Forbidden],
}) {}

export class DisarmLimitResume extends Domain.Command("DisarmLimitResume", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [LimitResumeDisarmed],
  rejects: [ThreadNotFound, ThreadArchivedError, Forbidden],
}) {}

export class RecordLimitResume extends Domain.Command("RecordLimitResume", {
  input: { threadId: ThreadId, runId: RunId, at: Schema.DateTimeUtc },
  events: [LimitResumeArmed],
}) {}

export class ResumeAfterLimit extends Domain.Command("ResumeAfterLimit", {
  input: { threadId: ThreadId, runId: RunId },
  events: [LimitResumeDue],
}) {}

export class CountAutoWake extends Domain.Command("CountAutoWake", {
  input: { threadId: ThreadId, at: Schema.DateTimeUtc },
  events: [AutoWakeCounted],
  rejects: [ThreadNotFound, AutoWakeLimitReached],
}) {}

export interface ThreadLaunch {
  readonly projectId: ProjectId;
  readonly lineage: Option.Option<ThreadLineage>;
  readonly title: Option.Option<Title>;
  readonly model: Option.Option<ModelSpec>;
  readonly workspace: Workspace;
  readonly origin: PeerOrigin;
  readonly modeCeiling: PermissionMode;
  readonly permissions: Permissions;
  readonly budget: Budget;
  readonly initialPrompt: Option.Option<BriefText>;
  readonly doneWhen: Option.Option<DoneWhenCommand>;
  readonly forkFrom: Option.Option<ForkPoint>;
}

export const nextAutoWakeWindow = (
  current: Option.Option<AutoWakeWindow>,
  at: DateTime.Utc
): Option.Option<AutoWakeWindow> => {
  const fresh = Option.some({ startedAt: at, count: 1 });

  if (Option.isNone(current)) {
    return fresh;
  }

  const window = current.value;
  const elapsed =
    DateTime.toEpochMillis(at) - DateTime.toEpochMillis(window.startedAt);

  if (elapsed >= AUTO_WAKE_WINDOW_MILLIS || elapsed < 0) {
    return fresh;
  }

  return window.count < MAX_AUTO_WAKES_PER_HOUR
    ? Option.some({ ...window, count: window.count + 1 })
    : Option.none();
};

const isScratchRoot = (
  lineage: Option.Option<ThreadLineage>,
  workspace: Workspace
): boolean => Option.isNone(lineage) && workspace._tag === "ScratchDir";

const scratchRootMode = (mode: PermissionMode): boolean =>
  mode === "full-access" || isReadOnlyMode(mode);

export const modeProblem = (
  mode: PermissionMode,
  ceiling: PermissionMode,
  lineage: Option.Option<ThreadLineage>,
  workspace: Workspace
): Option.Option<InvalidModeCeiling> => {
  if (!isModeWithin(mode, ceiling)) {
    return Option.some(
      new InvalidModeCeiling({ reason: "above_ceiling", mode, ceiling })
    );
  }

  return isScratchRoot(lineage, workspace) && !scratchRootMode(mode)
    ? Option.some(
        new InvalidModeCeiling({ reason: "scratch_full_access", mode, ceiling })
      )
    : Option.none();
};

export interface SubagentModes {
  readonly modeCeiling: PermissionMode;
  readonly mode: PermissionMode;
}

export const subagentModes = (
  parentMode: PermissionMode,
  requested: PermissionMode
): SubagentModes => ({
  modeCeiling: isReadOnlyMode(requested) ? READ_ONLY_MODE : parentMode,
  mode: requested,
});

export const readOnlySpawnProblem = (
  mode: PermissionMode,
  workspace: WorkspaceKind,
  doneWhen: Option.Option<DoneWhenCommand>
): Option.Option<InvalidReadOnlySpawn> => {
  if (!isReadOnlyMode(mode)) {
    return Option.none();
  }

  if (workspace === "GitWorktree") {
    return Option.some(new InvalidReadOnlySpawn({ reason: "worktree" }));
  }

  return Option.isSome(doneWhen)
    ? Option.some(new InvalidReadOnlySpawn({ reason: "done_when" }))
    : Option.none();
};

export const handSpawnProblem = (
  mode: PermissionMode,
  doneWhen: Option.Option<DoneWhenCommand>,
  model: Option.Option<ModelSpec>
): Option.Option<InvalidHandSpawn> => {
  if (isReadOnlyMode(mode)) {
    return Option.some(new InvalidHandSpawn({ reason: "read_only" }));
  }

  if (Option.isSome(doneWhen)) {
    return Option.some(new InvalidHandSpawn({ reason: "done_when" }));
  }

  return Option.isSome(model)
    ? Option.some(new InvalidHandSpawn({ reason: "model" }))
    : Option.none();
};

export const launchRequested = (
  launch: ThreadLaunch
): LaunchRequested | InvalidModeCeiling => {
  const problem = modeProblem(
    launch.permissions.mode,
    launch.modeCeiling,
    launch.lineage,
    launch.workspace
  );

  return Option.isSome(problem) ? problem.value : new LaunchRequested(launch);
};

export const launchWithModel = (
  threadId: ThreadId,
  launch: LaunchSpec,
  lastUsedModel: Option.Option<ModelSpec>
): LaunchSpec | ModelRequired =>
  Option.match(
    Option.orElse(launch.model, () => lastUsedModel),
    {
      onNone: () => new ModelRequired({ threadId }),
      onSome: (model) => ({ ...launch, model: Option.some(model) }),
    }
  );

export const topLevelLaunch = (
  projectId: ProjectId,
  launch: LaunchSpec,
  forkFrom: Option.Option<ForkPoint>
): LaunchRequested | InvalidModeCeiling | InvalidBudget =>
  isValidBudget(launch.budget)
    ? launchRequested({
        projectId,
        lineage: Option.none(),
        title: launch.title,
        model: launch.model,
        workspace: launch.workspace,
        origin: Option.none(),
        modeCeiling: launch.modeCeiling,
        permissions: launch.permissions,
        budget: launch.budget,
        initialPrompt: Option.none(),
        doneWhen: Option.none(),
        forkFrom,
      })
    : new InvalidBudget({ budget: launch.budget });

export const awaitsFirstTitle = (thread: ThreadRecord): boolean =>
  Option.isNone(thread.lineage) &&
  !thread.archived &&
  (Option.isNone(thread.title) ||
    Option.contains(thread.titleSource, "launch"));

export const generatedTitleEvents = (
  thread: ThreadRecord,
  command: RecordGeneratedTitle
): ReadonlyArray<ThreadRenamed> => {
  const replaceable =
    Equal.equals(thread.title, command.replacing) &&
    !Option.contains(thread.title, command.title);
  const allowed = command.basis === "conversation" || awaitsFirstTitle(thread);

  return replaceable && allowed
    ? [new ThreadRenamed({ title: command.title, source: "generated" })]
    : [];
};

export const launchStopped = (thread: ThreadRecord): boolean =>
  thread.archived ||
  thread.deleted ||
  thread.stopRequested ||
  thread.run.activity === "stopped" ||
  thread.run.activity === "failed";

export const launchRunId = (threadId: ThreadId): RunId => RunId.make(threadId);

export const couldNotStart = (threadId: ThreadId, run: RunState): boolean =>
  run.activity === "failed" &&
  Option.contains(run.runId, launchRunId(threadId));

export const launchRetryProblem = (
  thread: ThreadRecord
): Option.Option<CannotRetryLaunchReason> => {
  if (thread.launched) {
    return Option.some("launched");
  }

  if (thread.run.activity !== "failed") {
    return Option.some("not_failed");
  }

  return Option.isSome(thread.lineage)
    ? Option.some("has_parent")
    : Option.none();
};

export const canRetryLaunch = (thread: ThreadRecord): boolean =>
  !thread.archived && Option.isNone(launchRetryProblem(thread));

const retriedLaunch = (thread: ThreadRecord): ThreadRecord => ({
  ...thread,
  stopRequested: false,
  stop: Option.none(),
  run: {
    activity: "preparing",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
});

export const preparedWorkspace = (
  requested: Workspace,
  prepared: Workspace
): Workspace => (prepared._tag === requested._tag ? prepared : requested);

export const presentThread = (
  state: ThreadState,
  threadId: ThreadId
): ThreadRecord | ThreadNotFound =>
  state._tag === "Thread" ? state : new ThreadNotFound({ threadId });

export const existingThread = (
  state: ThreadState,
  threadId: ThreadId
): ThreadRecord | ThreadNotFound => {
  const present = presentThread(state, threadId);

  return present._tag === "Thread" && present.deleted
    ? new ThreadNotFound({ threadId })
    : present;
};

export const liveThread = (
  state: ThreadState,
  threadId: ThreadId
): ThreadRecord | ThreadNotFound | ThreadArchivedError => {
  const existing = existingThread(state, threadId);

  if (existing._tag !== "Thread") {
    return existing;
  }

  return existing.archived ? new ThreadArchivedError({ threadId }) : existing;
};

export interface StopAttribution {
  readonly reason: Option.Option<StopReason>;
  readonly requestedBy: Option.Option<ThreadId>;
}

const UNATTRIBUTED_STOP: StopAttribution = {
  reason: Option.none(),
  requestedBy: Option.none(),
};

export const stopEvents = (
  thread: ThreadRecord,
  subagents: SubagentStopPolicy,
  attribution: StopAttribution
): ReadonlyArray<StopRequested | WakeHeld> =>
  subagents === "stop" && !thread.wakeHeld
    ? [new StopRequested({ subagents, ...attribution }), new WakeHeld({})]
    : [new StopRequested({ subagents, ...attribution })];

const isLiveRun = ({ activity }: RunState): boolean =>
  activity === "preparing" || activity === "working";

const settlingNotRecorded = (
  threadId: ThreadId,
  runId: RunId,
  recorded: Pick<RecordedOutcome, "outcome" | "errorClass">
): HandSettling => ({
  ending:
    runId === launchRunId(threadId)
      ? "never_started"
      : endingNotRecorded(recorded),
  leftover: false,
});

const outcomeOfActivity = (activity: RunActivity): RunOutcome => {
  if (activity === "failed") {
    return "failed";
  }

  return activity === "stopped" ? "stopped" : "completed";
};

const runNotRecordedOnHand = (
  threadId: ThreadId,
  { run, stopRequested }: Pick<ThreadRecord, "run" | "stopRequested">,
  placed: RunOnHand
): RunOnHand => {
  const onHand: RunOnHand = {
    ...placed,
    stop: stopRequested ? "requested" : "none",
  };

  if (Option.isNone(run.runId) || Option.isNone(run.endedAt)) {
    return onHand;
  }

  const outcome = outcomeOfActivity(run.activity);

  return settledOnHand(
    onHand,
    outcome,
    settlingNotRecorded(threadId, run.runId.value, {
      outcome,
      errorClass: run.errorClass,
    })
  );
};

export const threadRunOnHand = (
  threadId: ThreadId,
  thread: Pick<ThreadRecord, "run" | "stopRequested" | "workspace">
): Option.Option<RunOnHand> =>
  Option.orElse(runOnHand(thread.run), () =>
    Option.map(runOnHand(placedOnHand(thread.workspace)), (placed) =>
      runNotRecordedOnHand(threadId, thread, placed)
    )
  );

const changedOnHand = (
  threadId: ThreadId,
  thread: ThreadRecord,
  change: (onHand: RunOnHand) => RunOnHand
): ThreadRecord =>
  Option.match(threadRunOnHand(threadId, thread), {
    onNone: () => thread,
    onSome: (onHand) => ({
      ...thread,
      run: { ...thread.run, onHand: change(onHand) },
    }),
  });

const askedToStopThere = (
  run: RunState,
  workspace: ThreadRecord["workspace"]
): RunState => {
  const onHand = run.onHand ?? placedOnHand(workspace).onHand;

  return onHand === undefined || Option.isSome(run.endedAt)
    ? run
    : { ...run, onHand: { ...onHand, stop: "requested" } };
};

const stopRecorded = (
  thread: ThreadRecord,
  event: StopRequested
): ThreadRecord => ({
  ...thread,
  run: askedToStopThere(thread.run, thread.workspace),
  stopRequested: true,
  limitResume: Option.none(),
  stop: Option.map(event.requestedBy, (requestedBy) => ({
    requestedBy,
    reason: event.reason,
  })),
});

export const parentStopOf = (thread: ThreadRecord): Option.Option<ParentStop> =>
  Option.filter(thread.stop, (stop) =>
    Option.exists(
      thread.lineage,
      (lineage) => lineage.parentThreadId === stop.requestedBy
    )
  ).pipe(Option.map((stop) => ({ reason: stop.reason })));

export const archiveEvents = (
  thread: ThreadRecord
): ReadonlyArray<StopRequested | WakeHeld | ThreadArchived> =>
  thread.archived
    ? []
    : [
        ...stopEvents(thread, "stop", UNATTRIBUTED_STOP),
        new ThreadArchived({}),
      ];

export const deleteEvents = (
  thread: ThreadRecord
): ReadonlyArray<StopRequested | WakeHeld | ThreadDeleted> => {
  if (thread.deleted) {
    return [];
  }

  return thread.archived
    ? [new ThreadDeleted({})]
    : [...stopEvents(thread, "stop", UNATTRIBUTED_STOP), new ThreadDeleted({})];
};

export const shownTitleOf = (state: ThreadState): Option.Option<Title> =>
  state._tag === "Thread" && !state.deleted ? state.title : Option.none();

const isSameRun = (run: RunState, runId: RunId): boolean =>
  Option.isSome(run.runId) && run.runId.value === runId;

export const limitedRunOf = (
  state: ThreadState,
  threadId: ThreadId
): Option.Option<RunId> =>
  state._tag === "Thread" &&
  !state.archived &&
  !state.deleted &&
  state.workspace._tag !== "HandFolder" &&
  state.run.activity === "failed" &&
  Option.contains(state.run.errorClass, "usage_limit") &&
  !couldNotStart(threadId, state.run) &&
  !Option.exists(state.lineage, (lineage) => lineage.relation !== "subagent")
    ? state.run.runId
    : Option.none();

export const armedFor = (
  state: ThreadState,
  runId: RunId
): Option.Option<LimitResume> =>
  state._tag === "Thread"
    ? Option.filter(state.limitResume, (armed) => armed.runId === runId)
    : Option.none();

const limitResumeArmedEvents = (
  state: ThreadState,
  command: RecordLimitResume
): ReadonlyArray<LimitResumeArmed> => {
  const resumable = Option.contains(
    limitedRunOf(state, command.threadId),
    command.runId
  );
  const unchanged = Option.exists(armedFor(state, command.runId), (armed) =>
    DateTime.Equivalence(armed.at, command.at)
  );

  return resumable && !unchanged
    ? [new LimitResumeArmed({ runId: command.runId, at: command.at })]
    : [];
};

const limitResumeDueEvents = (
  state: ThreadState,
  command: ResumeAfterLimit
): ReadonlyArray<LimitResumeDue> =>
  Option.contains(limitedRunOf(state, command.threadId), command.runId) &&
  Option.isSome(armedFor(state, command.runId))
    ? [new LimitResumeDue({ runId: command.runId })]
    : [];

const withoutLimitResume = (state: ThreadState): ThreadState =>
  state._tag === "Thread" ? { ...state, limitResume: Option.none() } : state;

const settledActivity = (outcome: RunOutcome): RunActivity => {
  if (outcome === "completed") {
    return "idle";
  }

  return outcome === "failed" ? "failed" : "stopped";
};

const startedRun = (
  thread: ThreadRecord,
  runId: RunId,
  at: DateTime.Utc
): ThreadRecord => ({
  ...thread,
  wakeHeld: false,
  stopRequested: false,
  stop: Option.none(),
  limitResume: Option.none(),
  run: {
    activity: "working",
    runId: Option.some(runId),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.some(at),
    endedAt: Option.none(),
    ...placedOnHand(thread.workspace),
  },
});

const settledHere = (
  threadId: ThreadId,
  thread: ThreadRecord,
  event: RunSettled
): PlacedRun => {
  const known =
    isLiveRun(thread.run) || isSameRun(thread.run, event.runId)
      ? threadRunOnHand(threadId, thread)
      : runOnHand(placedOnHand(thread.workspace));

  return Option.match(known, {
    onNone: () => ({}),
    onSome: (onHand) => ({
      onHand: settledOnHand(
        onHand,
        event.outcome,
        Option.getOrElse(event.onHand, () =>
          settlingNotRecorded(threadId, event.runId, event)
        )
      ),
    }),
  });
};

const settledRun = (
  threadId: ThreadId,
  thread: ThreadRecord,
  event: RunSettled
): ThreadRecord => {
  const current =
    thread.run.activity !== "working" || isSameRun(thread.run, event.runId);
  const spent = { ...thread, spent: event.spentAfter };

  if (!current) {
    return spent;
  }

  return Option.match(event.continuedBy, {
    onSome: (successor) => startedRun(spent, successor, event.at),
    onNone: () => ({
      ...spent,
      run: {
        ...thread.run,
        activity: settledActivity(event.outcome),
        runId: Option.some(event.runId),
        errorClass: event.errorClass,
        errorDetail: event.errorDetail,
        endedAt: Option.some(event.at),
        ...settledHere(threadId, thread, event),
      },
    }),
  });
};

const isOpenRunOf = (thread: ThreadRecord, runId: RunId): boolean =>
  thread.run.activity === "working" && isSameRun(thread.run, runId);

const isSettledRunOf = (thread: ThreadRecord, runId: RunId): boolean =>
  !isLiveRun(thread.run) && isSameRun(thread.run, runId);

const lostLinkOf = (thread: ThreadRecord): Option.Option<LostLink> =>
  Option.flatMap(runOnHand(thread.run), ({ linkLost }) => linkLost);

const linkEvents = (
  thread: ThreadRecord,
  { runId, lost }: RecordHandLink
): ReadonlyArray<RunLinkLost | RunLinkFound> => {
  if (!isOpenRunOf(thread, runId)) {
    return [];
  }

  const known = lostLinkOf(thread);

  if (Option.isNone(lost)) {
    return Option.isSome(known) ? [new RunLinkFound({ runId })] : [];
  }

  const now: LostLink = {
    ...lost.value,
    since: Option.match(known, {
      onNone: () => lost.value.since,
      onSome: ({ since }) => since,
    }),
  };

  return Option.exists(
    known,
    ({ detail, asked }) => detail === now.detail && asked === now.asked
  )
    ? []
    : [new RunLinkLost({ runId, lost: now })];
};

const saysTheSame = (
  threadId: ThreadId,
  thread: ThreadRecord,
  said: HandCorrection
): boolean =>
  thread.run.activity === settledActivity(said.outcome) &&
  Equal.equals(thread.run.errorClass, said.errorClass) &&
  Option.exists(threadRunOnHand(threadId, thread), ({ ending }) =>
    Option.contains(ending, said.ending)
  );

const closingEvents = (
  thread: ThreadRecord,
  { threadId, runId, at, by, correction }: CloseHandRun
): ReadonlyArray<RunCorrected | HandRunClosed> => {
  const current = isSettledRunOf(thread, runId);
  const corrected = Option.filter(
    correction,
    (said) => !(current && saysTheSame(threadId, thread, said))
  );

  return [
    ...Option.toArray(
      Option.map(
        corrected,
        ({ was, ...said }) =>
          new RunCorrected({
            runId,
            at,
            ...said,
            was: {
              ...was,
              recordedAt: current ? thread.run.endedAt : was.recordedAt,
            },
          })
      )
    ),
    new HandRunClosed({ runId, by }),
  ];
};

const correctedRun = (
  threadId: ThreadId,
  thread: ThreadRecord,
  event: RunCorrected
): ThreadRecord =>
  isSettledRunOf(thread, event.runId)
    ? changedOnHand(
        threadId,
        {
          ...thread,
          run: {
            ...thread.run,
            activity: settledActivity(event.outcome),
            errorClass: event.errorClass,
            errorDetail: event.errorDetail,
            endedAt: Option.some(event.at),
          },
        },
        (onHand) =>
          correctedOnHand(onHand, event.outcome, event.ending, {
            at: event.at,
            was: event.was,
          })
      )
    : thread;

const closedRun = (
  threadId: ThreadId,
  thread: ThreadRecord,
  { runId }: HandRunClosed
): ThreadRecord =>
  isSettledRunOf(thread, runId)
    ? changedOnHand(threadId, thread, (onHand) => ({
        ...onHand,
        leftover: false,
      }))
    : thread;

const withLink = (
  threadId: ThreadId,
  thread: ThreadRecord,
  runId: RunId,
  linkLost: Option.Option<LostLink>
): ThreadRecord =>
  isOpenRunOf(thread, runId)
    ? changedOnHand(threadId, thread, (onHand) => ({ ...onHand, linkLost }))
    : thread;

const permissionEvents = (
  thread: ThreadRecord,
  permissions: Permissions
): ReadonlyArray<InteractionModeChanged | PermissionsChanged> => {
  const changed = new PermissionsChanged({ permissions });

  return Option.isSome(thread.heldByPlanMode)
    ? [changed, new InteractionModeChanged({ interaction: "default" })]
    : [changed];
};

export const stillIdleAfter = (state: ThreadState, runId: RunId): boolean =>
  state._tag === "Thread" &&
  !state.archived &&
  !state.deleted &&
  state.run.activity === "idle" &&
  isSameRun(state.run, runId);

const runEvents = (
  thread: ThreadRecord,
  runId: RunId,
  report: RunReport
): ReadonlyArray<RunStarted | RunSettled> => {
  const sameRun = isSameRun(thread.run, runId);

  if (report._tag === "Started") {
    return sameRun && thread.run.activity === "working"
      ? []
      : [new RunStarted({ runId, at: report.at })];
  }

  return sameRun && thread.run.activity !== "working"
    ? []
    : [
        new RunSettled({
          runId,
          at: report.at,
          outcome: report.outcome,
          errorClass: report.errorClass,
          errorDetail: report.errorDetail,
          receipt: report.receipt,
          spentAfter: addSpend(thread.spent, report.receipt),
          ...(report._tag === "Settled"
            ? { continuedBy: report.continuedBy, onHand: Option.none() }
            : {
                continuedBy: Option.none(),
                onHand: Option.some(report.settling),
              }),
        }),
      ];
};

export class Thread extends Domain.Aggregate(
  "Thread",
  {
    id: ThreadId,
    state: ThreadState,
    initial: { _tag: "Absent" },
    invariants: {
      ModeWithinCeiling: (thread) =>
        thread._tag !== "Thread" ||
        isModeWithin(thread.permissions.mode, thread.modeCeiling),
      ScratchRootIsFullAccessOrReadOnly: (thread) =>
        thread._tag !== "Thread" ||
        !isScratchRoot(thread.lineage, thread.workspace) ||
        thread.permissions.mode === "full-access" ||
        thread.permissions.mode === "read-only",
      SpendIsNonNegative: (thread) =>
        thread._tag !== "Thread" ||
        (thread.spent.tokens >= 0 &&
          thread.spent.listMicros >= 0 &&
          thread.spent.unpricedTokens >= 0),
    },
    commands: [
      RequestLaunch,
      MarkLaunched,
      RetryLaunch,
      RenameThread,
      RegenerateTitle,
      RecordGeneratedTitle,
      SetModel,
      SetPermissions,
      SetInteractionMode,
      SetToolSwitches,
      SetBudget,
      RecordRunState,
      RecordHandStop,
      RecordHandLink,
      CloseHandRun,
      RequestStop,
      RequestSubagentStop,
      ArchiveThread,
      UnarchiveThread,
      DeleteChildThread,
      CompactWhenIdle,
      ArmLimitResume,
      DisarmLimitResume,
      RecordLimitResume,
      ResumeAfterLimit,
      CountAutoWake,
    ],
    keyOf: (command) => command.threadId,
    decide: {
      RequestLaunch: Effect.fn("Thread.RequestLaunch")(
        function* (thread, command) {
          const origin = yield* originForLaunch(Option.isNone(command.lineage));

          if (Option.isSome(command.forkFrom) && Option.isSome(origin)) {
            return yield* new Forbidden({ reason: "peer_scope" });
          }

          if (thread._tag === "Thread") {
            return yield* new ThreadExists({ threadId: command.threadId });
          }

          const { launch } = command;

          if (Option.isNone(command.lineage) && Option.isNone(launch.model)) {
            return yield* new ModelRequired({ threadId: command.threadId });
          }

          if (!isValidBudget(launch.budget)) {
            return yield* new InvalidBudget({ budget: launch.budget });
          }

          const requested = launchRequested({
            projectId: command.projectId,
            lineage: command.lineage,
            title: launch.title,
            model: launch.model,
            workspace: launch.workspace,
            origin,
            modeCeiling: launch.modeCeiling,
            permissions: launch.permissions,
            budget: launch.budget,
            initialPrompt: command.initialPrompt,
            doneWhen: command.doneWhen,
            forkFrom: command.forkFrom,
          });

          return requested._tag === "LaunchRequested"
            ? [requested]
            : yield* requested;
        }
      ),
      MarkLaunched: (thread, command) => {
        const live = liveThread(thread, command.threadId);

        if (live._tag !== "Thread") {
          return live;
        }

        return live.launched
          ? []
          : [
              new ThreadLaunched({
                workspace: preparedWorkspace(live.workspace, command.workspace),
              }),
            ];
      },
      RetryLaunch: Effect.fn("Thread.RetryLaunch")(function* (thread, command) {
        const live = liveThread(thread, command.threadId);

        if (live._tag !== "Thread") {
          return yield* live;
        }

        yield* commandThreadFrom(live);

        const problem = launchRetryProblem(live);

        return Option.isSome(problem)
          ? yield* new CannotRetryLaunch({
              threadId: command.threadId,
              reason: problem.value,
            })
          : [new LaunchRetried({})];
      }),
      RenameThread: Effect.fn("Thread.RenameThread")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          return Option.contains(live.title, command.title) &&
            Option.contains(live.titleSource, "user")
            ? []
            : [new ThreadRenamed({ title: command.title })];
        }
      ),
      RegenerateTitle: Effect.fn("Thread.RegenerateTitle")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          return live.launched
            ? [new TitleRegenerationRequested({})]
            : yield* new ThreadNotLaunched({ threadId: command.threadId });
        }
      ),
      RecordGeneratedTitle: (thread, command) => {
        const live = liveThread(thread, command.threadId);

        return live._tag === "Thread"
          ? generatedTitleEvents(live, command)
          : live;
      },
      SetModel: Effect.fn("Thread.SetModel")(function* (thread, command) {
        const live = liveThread(thread, command.threadId);

        if (live._tag !== "Thread") {
          return yield* live;
        }

        yield* commandThreadFrom(live);

        if (live.workspace._tag === "HandFolder") {
          return yield* new HandChoosesModel({ threadId: command.threadId });
        }

        return Option.contains(live.model, command.model)
          ? []
          : [new ModelChanged({ model: Option.some(command.model) })];
      }),
      SetPermissions: Effect.fn("Thread.SetPermissions")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          const problem = modeProblem(
            command.permissions.mode,
            live.modeCeiling,
            live.lineage,
            live.workspace
          );

          return Option.isSome(problem)
            ? yield* problem.value
            : permissionEvents(live, command.permissions);
        }
      ),
      SetInteractionMode: Effect.fn("Thread.SetInteractionMode")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadAsOrigin(live);

          return command.interaction === "plan" &&
            !isReadOnlyMode(live.permissions.mode)
            ? [
                new PermissionsChanged({
                  permissions: { ...live.permissions, mode: READ_ONLY_MODE },
                }),
              ]
            : [];
        }
      ),
      SetToolSwitches: Effect.fn("Thread.SetToolSwitches")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          if (!live.launched) {
            return yield* new ThreadNotLaunched({ threadId: command.threadId });
          }

          const toolSwitches = normalToolSwitches(command.toolSwitches);

          return sameToolSwitches(
            normalToolSwitches(live.toolSwitches),
            toolSwitches
          )
            ? []
            : [new ToolSwitchesChanged({ toolSwitches })];
        }
      ),
      SetBudget: Effect.fn("Thread.SetBudget")(function* (thread, command) {
        const live = liveThread(thread, command.threadId);

        if (live._tag !== "Thread") {
          return yield* live;
        }

        yield* commandThreadFrom(live);

        return isValidBudget(command.budget)
          ? [new BudgetUpdated({ budget: command.budget })]
          : yield* new InvalidBudget({ budget: command.budget });
      }),
      RecordRunState: (thread, command) => {
        const present = presentThread(thread, command.threadId);

        return present._tag === "Thread"
          ? runEvents(present, command.runId, command.report)
          : present;
      },
      RecordHandStop: (thread, { threadId, runId }) => {
        const present = presentThread(thread, threadId);

        if (present._tag !== "Thread") {
          return present;
        }

        return isOpenRunOf(present, runId) &&
          Option.exists(
            threadRunOnHand(threadId, present),
            ({ stop }) => stop === "none"
          )
          ? [new RunStopping({ runId })]
          : [];
      },
      RecordHandLink: (thread, command) => {
        const present = presentThread(thread, command.threadId);

        return present._tag === "Thread"
          ? linkEvents(present, command)
          : present;
      },
      CloseHandRun: (thread, command) => {
        const present = presentThread(thread, command.threadId);

        return present._tag === "Thread"
          ? closingEvents(present, command)
          : present;
      },
      RequestStop: Effect.fn("Thread.RequestStop")(function* (thread, command) {
        const live = liveThread(thread, command.threadId);

        if (live._tag !== "Thread") {
          return yield* live;
        }

        yield* commandThreadFrom(live);

        return stopEvents(live, command.subagents, UNATTRIBUTED_STOP);
      }),
      RequestSubagentStop: (thread, command) => {
        const live = liveThread(thread, command.threadId);

        return live._tag === "Thread"
          ? stopEvents(live, "stop", {
              reason: command.reason,
              requestedBy: Option.some(command.parentThreadId),
            })
          : live;
      },
      ArchiveThread: (thread, command) => {
        const present = existingThread(thread, command.threadId);

        return present._tag === "Thread" ? archiveEvents(present) : present;
      },
      UnarchiveThread: (thread, command) => {
        const present = existingThread(thread, command.threadId);

        if (present._tag !== "Thread") {
          return present;
        }

        return present.archived ? [new ThreadUnarchived({})] : [];
      },
      DeleteChildThread: (thread, command) => {
        const present = presentThread(thread, command.threadId);

        return present._tag === "Thread" ? deleteEvents(present) : present;
      },
      CompactWhenIdle: (thread, command) =>
        stillIdleAfter(thread, command.afterRunId)
          ? [new IdleCompactionDue({ afterRunId: command.afterRunId })]
          : [],
      ArmLimitResume: Effect.fn("Thread.ArmLimitResume")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          const limited = limitedRunOf(live, command.threadId);

          if (Option.isNone(limited)) {
            return yield* new NotUsageLimited({ threadId: command.threadId });
          }

          return [new LimitResumeRequested({ runId: limited.value })];
        }
      ),
      DisarmLimitResume: Effect.fn("Thread.DisarmLimitResume")(
        function* (thread, command) {
          const live = liveThread(thread, command.threadId);

          if (live._tag !== "Thread") {
            return yield* live;
          }

          yield* commandThreadFrom(live);

          return Option.match(live.limitResume, {
            onNone: () => [],
            onSome: (armed) => [
              new LimitResumeDisarmed({ runId: armed.runId }),
            ],
          });
        }
      ),
      RecordLimitResume: (thread, command) =>
        limitResumeArmedEvents(thread, command),
      ResumeAfterLimit: (thread, command) =>
        limitResumeDueEvents(thread, command),
      CountAutoWake: (thread, command) => {
        const present = presentThread(thread, command.threadId);

        if (present._tag !== "Thread") {
          return present;
        }

        return Option.match(nextAutoWakeWindow(present.autoWakes, command.at), {
          onNone: () =>
            new AutoWakeLimitReached({
              threadId: command.threadId,
              window: Option.getOrElse(present.autoWakes, () => ({
                startedAt: command.at,
                count: MAX_AUTO_WAKES_PER_HOUR,
              })),
            }),
          onSome: (window) => [new AutoWakeCounted({ window })],
        });
      },
    },
    evolve: {
      LaunchRequested: (thread, event, envelope) =>
        thread._tag === "Thread"
          ? thread
          : {
              _tag: "Thread" as const,
              projectId: event.projectId,
              lineage: event.lineage,
              title: event.title,
              titleSource: Option.map(
                event.title,
                (): ThreadTitleSource => "launch"
              ),
              model: event.model,
              workspace: event.workspace,
              origin: event.origin,
              modeCeiling: event.modeCeiling,
              permissions: event.permissions,
              budget: event.budget,
              spent: NOTHING_SPENT,
              run: {
                activity: "preparing" as const,
                runId: Option.none(),
                errorClass: Option.none(),
                errorDetail: Option.none(),
                startedAt: Option.none(),
                endedAt: Option.none(),
                ...placedOnHand(event.workspace),
              },
              launched: false,
              stopRequested: false,
              wakeHeld: false,
              archived: false,
              deleted: false,
              requestedAt: envelope.at,
              doneWhen: event.doneWhen,
              autoWakes: Option.none(),
              stop: Option.none(),
              forkFrom: event.forkFrom,
              heldByPlanMode: Option.none(),
              limitResume: Option.none(),
              toolSwitches: ALL_TOOLS_ON,
            },
      ThreadLaunched: (thread, event) =>
        thread._tag === "Thread" && !thread.launched
          ? {
              ...thread,
              workspace: event.workspace,
              launched: true,
              run:
                thread.run.activity === "preparing"
                  ? { ...thread.run, activity: "idle" as const }
                  : thread.run,
            }
          : thread,
      LaunchRetried: (thread) =>
        thread._tag === "Thread" && !thread.launched
          ? retriedLaunch(thread)
          : thread,
      ThreadRenamed: (thread, event) =>
        thread._tag === "Thread"
          ? {
              ...thread,
              title: Option.some(event.title),
              titleSource: Option.some(event.source),
            }
          : thread,
      TitleRegenerationRequested: (thread) => thread,
      ModelChanged: (thread, event) =>
        thread._tag === "Thread" ? { ...thread, model: event.model } : thread,
      PermissionsChanged: (thread, event) =>
        thread._tag === "Thread"
          ? withPermissions(thread, event.permissions)
          : thread,
      InteractionModeChanged: (thread, event) => {
        if (thread._tag !== "Thread") {
          return thread;
        }

        return event.interaction === "plan"
          ? heldReadOnly(thread)
          : releasedFromPlanMode(thread);
      },
      ToolSwitchesChanged: (thread, event) =>
        thread._tag === "Thread"
          ? { ...thread, toolSwitches: event.toolSwitches }
          : thread,
      BudgetUpdated: (thread, event) =>
        thread._tag === "Thread" ? { ...thread, budget: event.budget } : thread,
      RunStarted: (thread, event) =>
        thread._tag === "Thread"
          ? startedRun(thread, event.runId, event.at)
          : thread,
      RunSettled: (thread, event, { id }) =>
        thread._tag === "Thread" ? settledRun(id, thread, event) : thread,
      RunStopping: (thread, { runId }, { id }) =>
        thread._tag === "Thread" && isOpenRunOf(thread, runId)
          ? changedOnHand(id, thread, (onHand) => ({
              ...onHand,
              stop: "requested",
            }))
          : thread,
      RunLinkLost: (thread, event, { id }) =>
        thread._tag === "Thread"
          ? withLink(id, thread, event.runId, Option.some(event.lost))
          : thread,
      RunLinkFound: (thread, event, { id }) =>
        thread._tag === "Thread"
          ? withLink(id, thread, event.runId, Option.none())
          : thread,
      RunCorrected: (thread, event, { id }) =>
        thread._tag === "Thread" ? correctedRun(id, thread, event) : thread,
      HandRunClosed: (thread, event, { id }) =>
        thread._tag === "Thread" ? closedRun(id, thread, event) : thread,
      StopRequested: (thread, event) =>
        thread._tag === "Thread" ? stopRecorded(thread, event) : thread,
      WakeHeld: (thread) =>
        thread._tag === "Thread" ? { ...thread, wakeHeld: true } : thread,
      ThreadArchived: (thread) =>
        thread._tag === "Thread"
          ? { ...thread, archived: true, limitResume: Option.none() }
          : thread,
      ThreadUnarchived: (thread) =>
        thread._tag === "Thread" ? { ...thread, archived: false } : thread,
      ThreadDeleted: (thread) =>
        thread._tag === "Thread"
          ? { ...thread, deleted: true, limitResume: Option.none() }
          : thread,
      IdleCompactionDue: (thread) => thread,
      LimitResumeRequested: (thread) => thread,
      LimitResumeArmed: (thread, event) =>
        thread._tag === "Thread"
          ? {
              ...thread,
              limitResume: Option.some({ runId: event.runId, at: event.at }),
            }
          : thread,
      LimitResumeDisarmed: withoutLimitResume,
      LimitResumeDue: withoutLimitResume,
      AutoWakeCounted: (thread, event) =>
        thread._tag === "Thread"
          ? { ...thread, autoWakes: Option.some(event.window) }
          : thread,
    },
  },
  {
    description:
      "One conversation's control-plane record: its project, lineage, workspace, permissions, budget, spend, wake hold, run activity, and whether it was archived or deleted.",
  }
) {}
