import type { ProjectId, SubmissionId } from "@cairn/protocol/Ids";
import {
  ApprovalId,
  ConversationId,
  EntryId,
  NonNegativeInt,
  RunId,
  TaskId,
  ThreadId,
} from "@cairn/protocol/Ids";
import type { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import type {
  ApprovalDecision,
  LaunchEdits,
  QuestionAnswer,
  RuntimeMode,
} from "@cairn/protocol/Policy";
import {
  ApprovalRoute,
  ApprovalStatus,
  RuntimeRequestKind,
} from "@cairn/protocol/Policy";
import { GoalTally, RunFailureClass } from "@cairn/protocol/Shell";
import { SubagentStatus, SubagentTally } from "@cairn/protocol/Subagents";
import type { SubagentStopPolicy } from "@cairn/protocol/Subagents";
import type {
  FullEntry,
  HistoryPage,
  ThreadStreamItem,
  WhenBusy,
  WithdrawResult,
} from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { DateTime, Effect, Option, Stream } from "effect";
import { Context, Schema } from "effect";

export const HarnessErrorReason = Schema.Literals([
  "thread_not_found",
  "thread_busy",
  "submission_not_found",
  "approval_not_found",
  "entry_not_found",
  "invalid_input",
  "unavailable",
  "internal",
]);

export type HarnessErrorReason = typeof HarnessErrorReason.Type;

export class HarnessError extends Schema.TaggedError<HarnessError>()(
  "HarnessError",
  {
    message: Schema.String,
    reason: HarnessErrorReason,
    retryable: Schema.Boolean,
    threadId: Schema.OptionFromNullOr(ThreadId),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface EnsureThread {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly model: ModelRef;
  readonly thinkingLevel: ThinkingLevel;
  readonly cwd: string;
  readonly instructions: Option.Option<string>;
  readonly runtimeMode: RuntimeMode;
}

export interface ThreadHandle {
  readonly threadId: ThreadId;
  readonly conversationId: ConversationId;
  readonly created: boolean;
}

export interface ThreadAgentChange {
  readonly model: Option.Option<ModelRef>;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
  readonly cwd: Option.Option<string>;
  readonly runtimeMode: Option.Option<RuntimeMode>;
}

export interface InputEntry {
  readonly kind: string;
  readonly data: JsonValue;
}

export interface PassiveEntry extends InputEntry {
  readonly requestId: string;
}

export interface PassiveNote extends PassiveEntry {
  readonly model: ReadonlyArray<TextContent>;
}

export interface HarnessTurnInput {
  readonly requestId: string;
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly entry: Option.Option<InputEntry>;
  readonly whenBusy: WhenBusy;
}

export interface SubmissionRef {
  readonly submissionId: SubmissionId;
  readonly status: "queued" | "placed" | "done" | "unanswered";
}

export interface StopOptions {
  readonly clearQueue: boolean;
  readonly subagents: SubagentStopPolicy;
}

export interface HistoryQuery {
  readonly before: EntryId;
  readonly limit: number;
}

export interface EntryImage {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export type ThreadFrame = ThreadStreamItem;

export interface ApprovalAnswerInput {
  readonly decision: ApprovalDecision;
  readonly reason: Option.Option<string>;
  readonly answers: Option.Option<ReadonlyArray<QuestionAnswer>>;
  readonly launch: Option.Option<LaunchEdits>;
}

export interface PendingApproval {
  readonly id: ApprovalId;
  readonly kind: RuntimeRequestKind;
  readonly askedAt: number;
  readonly route: ApprovalRoute;
  readonly origin: Option.Option<ThreadId>;
}

export interface LastRunFailure {
  readonly failure: RunFailureInfo;
  readonly at: Option.Option<DateTime.Utc>;
}

export interface LiveThreadState {
  readonly threadId: ThreadId;
  readonly conversationId: ConversationId;
  readonly runId: Option.Option<RunId>;
  readonly queueLength: number;
  readonly pendingApprovals: ReadonlyArray<PendingApproval>;
  readonly lastRunFailure: Option.Option<LastRunFailure>;
}

export interface HarnessCapabilities {
  readonly durable: boolean;
  readonly live: boolean;
}

export const UsageLimitPlan = Schema.Literals([
  "claude",
  "codex",
  "opencode-go",
]);

export type UsageLimitPlan = typeof UsageLimitPlan.Type;

export const RunFailureInfo = Schema.Struct({
  class: RunFailureClass,
  retryable: Schema.Boolean,
  resetAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  plan: Schema.OptionFromNullOr(UsageLimitPlan),
});

export type RunFailureInfo = typeof RunFailureInfo.Type;

export const ThreadEnsured = Schema.TaggedStruct("ThreadEnsured", {
  threadId: ThreadId,
  conversationId: ConversationId,
  parent: Schema.OptionFromNullOr(ThreadId),
});

export const RunStarted = Schema.TaggedStruct("RunStarted", {
  threadId: ThreadId,
  runId: RunId,
  at: Schema.DateTimeUtc,
});

export const RunTerminal = Schema.TaggedStruct("RunTerminal", {
  threadId: ThreadId,
  runId: RunId,
  status: Schema.Literals(["completed", "interrupted", "failed"]),
  failure: Schema.OptionFromNullOr(RunFailureInfo),
  at: Schema.DateTimeUtc,
});

export const MessageCommitted = Schema.TaggedStruct("MessageCommitted", {
  threadId: ThreadId,
  entryId: EntryId,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  at: Schema.DateTimeUtc,
});

export const QueueChanged = Schema.TaggedStruct("QueueChanged", {
  threadId: ThreadId,
  length: NonNegativeInt,
});

export const RuntimeRequestUpdated = Schema.TaggedStruct(
  "RuntimeRequestUpdated",
  {
    threadId: ThreadId,
    id: ApprovalId,
    kind: RuntimeRequestKind,
    status: ApprovalStatus,
    route: Schema.optional(ApprovalRoute),
    origin: Schema.optional(ThreadId),
  }
);

export const UsageUpdated = Schema.TaggedStruct("UsageUpdated", {
  threadId: ThreadId,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
});

export const SubagentUpdated = Schema.TaggedStruct("SubagentUpdated", {
  threadId: ThreadId,
  child: ThreadId,
  status: SubagentStatus,
  tally: SubagentTally,
});

export const SubagentTallyUpdated = Schema.TaggedStruct(
  "SubagentTallyUpdated",
  {
    threadId: ThreadId,
    tally: SubagentTally,
  }
);

export const GoalUpdated = Schema.TaggedStruct("GoalUpdated", {
  threadId: ThreadId,
  tally: Schema.Option(GoalTally),
});

export const CompactionStarted = Schema.TaggedStruct("CompactionStarted", {
  threadId: ThreadId,
  taskId: TaskId,
});

export const CompactionEnded = Schema.TaggedStruct("CompactionEnded", {
  threadId: ThreadId,
  taskId: TaskId,
  failed: Schema.Boolean,
});

export const HarnessEvent = Schema.Union([
  ThreadEnsured,
  RunStarted,
  RunTerminal,
  MessageCommitted,
  QueueChanged,
  RuntimeRequestUpdated,
  UsageUpdated,
  SubagentUpdated,
  SubagentTallyUpdated,
  GoalUpdated,
  CompactionStarted,
  CompactionEnded,
]);

export type HarnessEvent = typeof HarnessEvent.Type;

export class HarnessSeam extends Context.Service<
  HarnessSeam,
  {
    ensureThread(
      input: EnsureThread
    ): Effect.Effect<ThreadHandle, HarnessError>;
    configure(
      threadId: ThreadId,
      change: ThreadAgentChange
    ): Effect.Effect<void, HarnessError>;
    submit(
      threadId: ThreadId,
      input: HarnessTurnInput
    ): Effect.Effect<SubmissionRef, HarnessError>;
    stop(
      threadId: ThreadId,
      options: StopOptions
    ): Effect.Effect<ReadonlyArray<ThreadId>, HarnessError>;
    withdraw(
      threadId: ThreadId,
      submissionId: SubmissionId
    ): Effect.Effect<WithdrawResult, HarnessError>;
    respond(
      threadId: ThreadId,
      approvalId: ApprovalId,
      answer: ApprovalAnswerInput
    ): Effect.Effect<void, HarnessError>;
    write(
      threadId: ThreadId,
      entry: PassiveEntry | PassiveNote
    ): Effect.Effect<void, HarnessError>;
    compact(
      threadId: ThreadId,
      instructions: Option.Option<string>
    ): Effect.Effect<void, HarnessError>;
    watch(threadId: ThreadId): Stream.Stream<ThreadFrame, HarnessError>;
    whenEnsured(threadId: ThreadId): Effect.Effect<void, HarnessError>;
    document(
      threadId: ThreadId,
      kind: string
    ): Effect.Effect<Option.Option<JsonValue>, HarnessError>;
    history(
      threadId: ThreadId,
      query: HistoryQuery
    ): Effect.Effect<HistoryPage, HarnessError>;
    entry(
      threadId: ThreadId,
      entryId: EntryId
    ): Effect.Effect<FullEntry, HarnessError>;
    entryImage(
      threadId: ThreadId,
      entryId: EntryId,
      index: number
    ): Effect.Effect<EntryImage, HarnessError>;
    readonly events: Stream.Stream<HarnessEvent>;
    readonly inspect: Effect.Effect<
      ReadonlyArray<LiveThreadState>,
      HarnessError
    >;
    readonly capabilities: HarnessCapabilities;
  }
>()("cairn/server/brain/HarnessSeam") {}
