import { NonNegativeInt } from "@cairn/domain/Types";
import { Schema } from "effect";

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

export const LiveDelta = Schema.Union([
  Schema.TaggedStruct("TextDelta", { text: Schema.String }),
  Schema.TaggedStruct("ThinkingDelta", { text: Schema.String }),
  Schema.TaggedStruct("ToolOutput", {
    callId: Schema.String,
    chunk: Schema.String,
  }),
]);

export type LiveDelta = typeof LiveDelta.Type;

export const TranscriptEvent = Schema.Union([
  Schema.TaggedStruct("Snapshot", { window: TranscriptWindow }),
  Schema.TaggedStruct("Appended", { item: TranscriptItem }),
  Schema.TaggedStruct("Live", { delta: LiveDelta }),
]);

export type TranscriptEvent = typeof TranscriptEvent.Type;

export const HISTORY_PAGE_LIMIT = 50;

export const HISTORY_MAX_LIMIT = 200;
