import { Schema } from "effect";

import { AttachmentRef, NonNegativeInt } from "../Types.ts";

export const TranscriptRole = Schema.Literals([
  "user",
  "brain_input",
  "notice",
  "note",
  "assistant",
  "tool_result",
  "compaction",
  "reset",
  "other",
]);

export type TranscriptRole = typeof TranscriptRole.Type;

export const TranscriptItem = Schema.Struct({
  offset: NonNegativeInt,
  entryId: NonNegativeInt,
  kind: Schema.String,
  role: TranscriptRole,
  from: Schema.NullOr(Schema.String),
  content: Schema.Json,
  data: Schema.Json,
  truncated: Schema.Boolean,
});

export type TranscriptItem = typeof TranscriptItem.Type;

export const TranscriptWindow = Schema.Struct({
  entriesOffset: NonNegativeInt,
  activeEntries: NonNegativeInt,
  items: Schema.Array(TranscriptItem),
});

export type TranscriptWindow = typeof TranscriptWindow.Type;

export const LiveToolStatus = Schema.Literals([
  "pending",
  "running",
  "sleeping",
  "waiting",
  "done",
]);

export type LiveToolStatus = typeof LiveToolStatus.Type;

export const LiveToolSlot = Schema.Struct({
  callId: Schema.String,
  name: Schema.String,
  status: LiveToolStatus,
  argsPreview: Schema.String,
});

export type LiveToolSlot = typeof LiveToolSlot.Type;

export const BackgroundCommandStatus = Schema.Literals([
  "running",
  "exited",
  "killed",
  "timed_out",
  "stopped",
  "cut_off",
  "not_started",
]);

export type BackgroundCommandStatus = typeof BackgroundCommandStatus.Type;

export const BackgroundCommandLine = Schema.Struct({
  commandId: NonNegativeInt,
  command: Schema.String,
  status: BackgroundCommandStatus,
  startedAt: Schema.Finite,
  endedAt: Schema.OptionFromNullOr(Schema.Finite),
  exitCode: Schema.OptionFromNullOr(Schema.Int),
  signal: Schema.OptionFromNullOr(Schema.String),
});

export type BackgroundCommandLine = typeof BackgroundCommandLine.Type;

export const LiveDelta = Schema.Union([
  Schema.TaggedStruct("TextDelta", { text: Schema.String }),
  Schema.TaggedStruct("ThinkingDelta", { text: Schema.String }),
  Schema.TaggedStruct("ToolOutput", {
    callId: Schema.String,
    chunk: Schema.String,
  }),
  Schema.TaggedStruct("ToolSlots", { tools: Schema.Array(LiveToolSlot) }),
  Schema.TaggedStruct("Compaction", { active: Schema.Boolean }),
  Schema.TaggedStruct("Retry", {
    attempt: Schema.Int,
    maxAttempts: Schema.Int,
    delayMs: Schema.Int,
  }),
  Schema.TaggedStruct("RetryEnded", {}),
  Schema.TaggedStruct("Context", {
    usedTokens: Schema.Int,
    windowTokens: Schema.NullOr(Schema.Int),
    compactAt: Schema.NullOr(Schema.Int),
  }),
  Schema.TaggedStruct("Background", {
    commands: Schema.Array(BackgroundCommandLine),
  }),
]);

export type LiveDelta = typeof LiveDelta.Type;

export const QueuedFrom = Schema.Literals(["user", "brain", "note"]);

export type QueuedFrom = typeof QueuedFrom.Type;

export const QueuedMode = Schema.Literals(["steer", "followUp"]);

export type QueuedMode = typeof QueuedMode.Type;

export const QueuedRow = Schema.Struct({
  submissionId: NonNegativeInt,
  requestId: Schema.OptionFromNullOr(Schema.String),
  mode: QueuedMode,
  from: QueuedFrom,
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

export type QueuedRow = typeof QueuedRow.Type;

export const QueueState = Schema.Struct({
  items: Schema.Array(QueuedRow),
  held: Schema.Boolean,
});

export type QueueState = typeof QueueState.Type;

export const EMPTY_QUEUE: QueueState = { items: [], held: false };

export const TranscriptEvent = Schema.Union([
  Schema.TaggedStruct("Snapshot", { window: TranscriptWindow }),
  Schema.TaggedStruct("Batch", {
    activeEntries: NonNegativeInt,
    items: Schema.Array(TranscriptItem),
  }),
  Schema.TaggedStruct("Appended", { item: TranscriptItem }),
  Schema.TaggedStruct("Live", { delta: LiveDelta }),
  Schema.TaggedStruct("Queue", QueueState.fields),
]);

export type TranscriptEvent = typeof TranscriptEvent.Type;

export const TranscriptHeartbeat = Schema.TaggedStruct("Heartbeat", {});

export const TranscriptFrame = Schema.Union([
  ...TranscriptEvent.members,
  TranscriptHeartbeat,
]);

export type TranscriptFrame = typeof TranscriptFrame.Type;

export const ThreadFindMatch = Schema.Struct({
  offset: NonNegativeInt,
  entryId: NonNegativeInt,
  count: NonNegativeInt,
});

export type ThreadFindMatch = typeof ThreadFindMatch.Type;

export const ThreadFindResult = Schema.Struct({
  total: NonNegativeInt,
  matches: Schema.Array(ThreadFindMatch),
  truncated: Schema.Boolean,
});

export type ThreadFindResult = typeof ThreadFindResult.Type;
