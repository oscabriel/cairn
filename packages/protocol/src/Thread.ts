import { Schema } from "effect";

import { MAX_ATTACHMENTS_PER_TURN } from "./Attachments.ts";
import {
  ApprovalId,
  AttachmentId,
  ConversationId,
  DisplayText,
  EntryId,
  NonNegativeInt,
  PositiveInt,
  RequestId,
  SubmissionId,
  TaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ModelRef, ThinkingLevel } from "./Models.ts";
import {
  APPROVALS_DOCUMENT,
  ApprovalDecision,
  GOAL_DOCUMENT,
  LaunchEdits,
  PERMISSIONS_DOCUMENT,
  QuestionAnswer,
  RuntimeMode,
} from "./Policy.ts";
import {
  CHILD_DOCUMENT,
  ESCALATIONS_DOCUMENT,
  SUBAGENTS_DOCUMENT,
  SubagentStopPolicy,
} from "./Subagents.ts";
import { WORKFLOWS_DOCUMENT } from "./Workflows.ts";

export const WIRE_STRING_LIMIT_BYTES = 32_768;

export const TRUNCATION_MARKER = "\n… output truncated for transport";

export const FULL_ENTRY_LIMIT_BYTES = 256 * 1024;

export const VISIBLE_DOCUMENTS: ReadonlyArray<string> = [
  "pi.agent",
  "pi.live",
  "pi.inbox",
  "pi.usage",
  APPROVALS_DOCUMENT,
  PERMISSIONS_DOCUMENT,
  GOAL_DOCUMENT,
  SUBAGENTS_DOCUMENT,
  CHILD_DOCUMENT,
  ESCALATIONS_DOCUMENT,
  WORKFLOWS_DOCUMENT,
];

export type PlainJson<T> = T extends string | number | boolean | null
  ? T
  : T extends ReadonlyArray<infer Item>
    ? Array<PlainJson<Item>>
    : { -readonly [Key in keyof T]: PlainJson<T[Key]> };

export type DocumentState<S extends Schema.Top> = PlainJson<S["Encoded"]>;

const Segment = Schema.Union([Schema.String, Schema.Int]);

const Path = Schema.Array(Segment);

const NonEmptyPath = Schema.NonEmptyArray(Segment);

export const Op = Schema.Union([
  Schema.Tuple([Schema.Literal("r"), Schema.Json]),
  Schema.Tuple([Schema.Literal("s"), NonEmptyPath, Schema.Json]),
  Schema.Tuple([Schema.Literal("d"), NonEmptyPath]),
  Schema.Tuple([Schema.Literal("a"), NonEmptyPath, Schema.String]),
  Schema.Tuple([Schema.Literal("t"), NonEmptyPath, NonNegativeInt]),
  Schema.Tuple([
    Schema.Literal("p"),
    Path,
    NonNegativeInt,
    NonNegativeInt,
    Schema.Array(Schema.Json),
  ]),
  Schema.Tuple([Schema.Literal("m"), Path, Schema.Array(NonNegativeInt)]),
]);

export type Op = typeof Op.Type;

export const ProjectedImage = Schema.Struct({
  type: Schema.Literal("image"),
  mimeType: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
  ref: Schema.Union([
    Schema.TaggedStruct("Attachment", { attachmentId: AttachmentId }),
    Schema.TaggedStruct("EntryImage", {
      entryId: EntryId,
      index: NonNegativeInt,
    }),
  ]),
});

export type ProjectedImage = typeof ProjectedImage.Type;

export const Entry = Schema.Struct({
  id: EntryId,
  conversationId: ConversationId,
  kind: Schema.String,
  model: Schema.optionalKey(Schema.Array(Schema.Json)),
  data: Schema.optionalKey(Schema.Json),
  head: Schema.optionalKey(EntryId),
  edits: Schema.optionalKey(Schema.Array(Schema.Json)),
  byTaskId: Schema.optionalKey(TaskId),
});

export type Entry = typeof Entry.Type;

export const NOTICE_ENTRY_KIND = "cairn.notice";

export const NoticeEntryData = Schema.Struct({
  reason: Schema.Literals([
    "launch_failed",
    "budget_warning",
    "budget_stopped",
  ]),
  text: Schema.String,
});

export type NoticeEntryData = typeof NoticeEntryData.Type;

export const ConversationRecord = Schema.Struct({
  id: ConversationId,
  parent: Schema.optionalKey(
    Schema.Struct({ conversationId: ConversationId, at: EntryId })
  ),
  owner: Schema.optionalKey(
    Schema.Struct({ conversationId: ConversationId, taskId: TaskId })
  ),
});

export type ConversationRecord = typeof ConversationRecord.Type;

export const ConversationView = Schema.Struct({
  conversation: ConversationRecord,
  entries: Schema.Array(Entry),
  docs: Schema.Record(Schema.String, Schema.Json),
});

export type ConversationView = typeof ConversationView.Type;

export const ThreadSnapshotItem = Schema.TaggedStruct("Snapshot", {
  seq: NonNegativeInt,
  view: ConversationView,
  entriesOffset: NonNegativeInt,
  hasMoreHistory: Schema.Boolean,
});

export const ThreadOpsItem = Schema.TaggedStruct("Ops", {
  seq: NonNegativeInt,
  ops: Schema.Array(Op),
});

export const ThreadStreamItem = Schema.Union([
  ThreadSnapshotItem,
  ThreadOpsItem,
]);

export type ThreadStreamItem = typeof ThreadStreamItem.Type;

export const SubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
});

export type SubscribeThreadInput = typeof SubscribeThreadInput.Type;

export const HistoryInput = Schema.Struct({
  threadId: ThreadId,
  before: EntryId,
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(500)),
});

export type HistoryInput = typeof HistoryInput.Type;

export const HistoryPage = Schema.Struct({
  entries: Schema.Array(Entry),
  hasMore: Schema.Boolean,
});

export type HistoryPage = typeof HistoryPage.Type;

export const EntryInput = Schema.Struct({
  threadId: ThreadId,
  entryId: EntryId,
});

export type EntryInput = typeof EntryInput.Type;

export const FullEntry = Schema.Struct({
  entry: Entry,
  truncated: Schema.Boolean,
});

export type FullEntry = typeof FullEntry.Type;

export const WhenBusy = Schema.Literals(["steer", "followUp", "reject"]);

export type WhenBusy = typeof WhenBusy.Type;

export const TurnInput = Schema.Struct({
  requestId: RequestId,
  text: Schema.String.check(Schema.isMaxLength(120_000)),
  attachments: Schema.Array(AttachmentId).check(
    Schema.isMaxLength(MAX_ATTACHMENTS_PER_TURN)
  ),
  skillRefs: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
});

export type TurnInput = typeof TurnInput.Type;

export const SendInput = Schema.Struct({
  threadId: ThreadId,
  input: TurnInput,
  whenBusy: WhenBusy,
});

export type SendInput = typeof SendInput.Type;

export const SendResult = Schema.Struct({
  submissionId: SubmissionId,
});

export type SendResult = typeof SendResult.Type;

export const StopInput = Schema.Struct({
  threadId: ThreadId,
  clearQueue: Schema.Boolean,
  subagents: Schema.OptionFromOptionalKey(SubagentStopPolicy),
});

export type StopInput = typeof StopInput.Type;

export const WithdrawInput = Schema.Struct({
  threadId: ThreadId,
  submissionId: SubmissionId,
});

export type WithdrawInput = typeof WithdrawInput.Type;

export const WithdrawResult = Schema.Struct({
  withdrawn: Schema.Boolean,
});

export type WithdrawResult = typeof WithdrawResult.Type;

export const ConfigureInput = Schema.Struct({
  threadId: ThreadId,
  model: Schema.OptionFromOptionalKey(ModelRef),
  thinkingLevel: Schema.OptionFromOptionalKey(ThinkingLevel),
  runtimeMode: Schema.OptionFromOptionalKey(RuntimeMode),
});

export type ConfigureInput = typeof ConfigureInput.Type;

export const RespondInput = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  decision: ApprovalDecision,
  reason: Schema.OptionFromOptionalKey(DisplayText),
  answers: Schema.OptionFromOptionalKey(
    Schema.Array(QuestionAnswer).check(Schema.isMaxLength(9))
  ),
  launch: Schema.OptionFromOptionalKey(LaunchEdits),
});

export type RespondInput = typeof RespondInput.Type;
