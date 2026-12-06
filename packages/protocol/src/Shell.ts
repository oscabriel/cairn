import { Effect, Option, Schema } from "effect";

import {
  ApprovalId,
  DisplayText,
  EntryId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ModelRef, ThinkingLevel } from "./Models.ts";
import { RuntimeMode, RuntimeRequestKind } from "./Policy.ts";
import { SpendSummary } from "./Spend.ts";
import { NO_SUBAGENTS, SubagentTally, ThreadLineage } from "./Subagents.ts";

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtc);

const added = <S extends Schema.Top>(schema: S, fallback: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(fallback)));

export const ProjectShell = Schema.Struct({
  id: ProjectId,
  title: DisplayText,
  kind: Schema.Literals(["folder", "scratch"]),
  workspaceRoot: TrimmedNonEmptyString,
  repository: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  defaultModel: Schema.OptionFromNullOr(ModelRef),
  projectThreadId: added(Schema.OptionFromNullOr(ThreadId), null),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
});

export type ProjectShell = typeof ProjectShell.Type;

export const ThreadActivity = Schema.Literals([
  "idle",
  "preparing",
  "running",
  "waiting",
  "failed",
]);

export type ThreadActivity = typeof ThreadActivity.Type;

export const RunFailureClass = Schema.Literals([
  "usage_limit",
  "provider_error",
  "transport_error",
  "brain_restart",
  "unknown",
]);

export type RunFailureClass = typeof RunFailureClass.Type;

export const WaitingFor = Schema.Literals(["claude_slot", "parent", "none"]);

export type WaitingFor = typeof WaitingFor.Type;

export const PendingRuntimeRequest = Schema.Struct({
  id: ApprovalId,
  kind: RuntimeRequestKind,
  createdAt: Schema.DateTimeUtc,
  origin: added(Schema.OptionFromNullOr(ThreadId), null),
});

export type PendingRuntimeRequest = typeof PendingRuntimeRequest.Type;

export const LatestVisibleMessage = Schema.Struct({
  entryId: EntryId,
  role: Schema.Literals(["user", "assistant"]),
  text: DisplayText,
  at: Schema.DateTimeUtc,
});

export type LatestVisibleMessage = typeof LatestVisibleMessage.Type;

export const SettledOverride = Schema.Literals(["settled", "active"]);

export type SettledOverride = typeof SettledOverride.Type;

export const GoalTally = Schema.Struct({
  total: NonNegativeInt,
  met: NonNegativeInt,
  failed: NonNegativeInt,
});

export type GoalTally = typeof GoalTally.Type;

export const ThreadShell = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: DisplayText,
  provider: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
  thinkingLevel: ThinkingLevel,
  runtimeMode: RuntimeMode,
  branch: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  worktreePath: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  activity: ThreadActivity,
  activeRunId: Schema.OptionFromNullOr(RunId),
  latestRunRequestedAt: OptionalTime,
  latestRunStartedAt: OptionalTime,
  latestRunCompletedAt: OptionalTime,
  queueLength: NonNegativeInt,
  lastError: Schema.OptionFromNullOr(DisplayText),
  lastErrorClass: Schema.OptionFromNullOr(RunFailureClass),
  usageLimitResetAt: OptionalTime,
  waitingFor: WaitingFor,
  pendingRuntimeRequest: Schema.OptionFromNullOr(PendingRuntimeRequest),
  latestVisibleMessage: Schema.OptionFromNullOr(LatestVisibleMessage),
  latestUserMessageAt: OptionalTime,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  archivedAt: OptionalTime,
  settledOverride: Schema.OptionFromNullOr(SettledOverride),
  settledAt: OptionalTime,
  unsettledAt: OptionalTime,
  snoozedUntil: OptionalTime,
  snoozedAt: OptionalTime,
  pinnedAt: OptionalTime,
  pinOrderKey: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  activeOrderKey: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  autoSettleDisabledAt: OptionalTime,
  lastVisitedAt: OptionalTime,
  lineage: added(Schema.OptionFromNullOr(ThreadLineage), null),
  subagents: added(SubagentTally, NO_SUBAGENTS),
  goal: added(Schema.OptionFromNullOr(GoalTally), null),
  spend: added(Schema.OptionFromNullOr(SpendSummary), null),
  pendingCount: added(NonNegativeInt, 0),
});

export type ThreadShell = typeof ThreadShell.Type;

export const BARE_ROW_FIELDS = {
  lineage: Option.none(),
  subagents: NO_SUBAGENTS,
  goal: Option.none(),
  spend: Option.none(),
  pendingCount: 0,
} satisfies Pick<
  ThreadShell,
  "lineage" | "subagents" | "goal" | "spend" | "pendingCount"
>;

export const ShellSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(ProjectShell),
  threads: Schema.Array(ThreadShell),
});

export type ShellSnapshot = typeof ShellSnapshot.Type;

export const ShellSnapshotItem = Schema.TaggedStruct("Snapshot", {
  snapshot: ShellSnapshot,
});

export const ShellSynchronizedItem = Schema.TaggedStruct("Synchronized", {});

export const ProjectUpdatedItem = Schema.TaggedStruct("ProjectUpdated", {
  sequence: NonNegativeInt,
  project: ProjectShell,
});

export const ProjectRemovedItem = Schema.TaggedStruct("ProjectRemoved", {
  sequence: NonNegativeInt,
  projectId: ProjectId,
});

export const ThreadUpdatedItem = Schema.TaggedStruct("ThreadUpdated", {
  sequence: NonNegativeInt,
  thread: ThreadShell,
});

export const ThreadRemovedItem = Schema.TaggedStruct("ThreadRemoved", {
  sequence: NonNegativeInt,
  threadId: ThreadId,
});

export const ShellStreamItem = Schema.Union([
  ShellSnapshotItem,
  ShellSynchronizedItem,
  ProjectUpdatedItem,
  ProjectRemovedItem,
  ThreadUpdatedItem,
  ThreadRemovedItem,
]);

export type ShellStreamItem = typeof ShellStreamItem.Type;

export type ShellDelta = Exclude<
  ShellStreamItem,
  { readonly _tag: "Snapshot" } | { readonly _tag: "Synchronized" }
>;

export const PreviousThreadsCursor = Schema.Struct({
  archivedAt: Schema.DateTimeUtc,
  threadId: ThreadId,
});

export type PreviousThreadsCursor = typeof PreviousThreadsCursor.Type;

export const PREVIOUS_THREADS_PAGE_MAX = 50;

export const PreviousThreadsInput = Schema.Struct({
  projectId: ProjectId,
  after: Schema.OptionFromNullOr(PreviousThreadsCursor),
  limit: PositiveInt.check(
    Schema.isLessThanOrEqualTo(PREVIOUS_THREADS_PAGE_MAX)
  ),
});

export type PreviousThreadsInput = typeof PreviousThreadsInput.Type;

export const PreviousThreadsPage = Schema.Struct({
  threads: Schema.Array(ThreadShell),
  next: Schema.OptionFromNullOr(PreviousThreadsCursor),
});

export type PreviousThreadsPage = typeof PreviousThreadsPage.Type;

export const EarlierThreadInput = Schema.Struct({ threadId: ThreadId });

export type EarlierThreadInput = typeof EarlierThreadInput.Type;

export const SubscribeShellInput = Schema.Struct({
  afterSequence: Schema.OptionFromNullOr(NonNegativeInt),
  requestCompletionMarker: Schema.Boolean,
});

export type SubscribeShellInput = typeof SubscribeShellInput.Type;
