import { Schema } from "effect";

export const NonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const TrimmedNonEmptyString = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1)
);

export const DisplayText = Schema.String.check(Schema.isMaxLength(4096));

const OpaqueToken = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u)
);

const Uuid7 = Schema.String.check(Schema.isUUID(7));

export const ProjectId = OpaqueToken.pipe(Schema.brand("ProjectId"));

export type ProjectId = typeof ProjectId.Type;

export const ThreadId = Uuid7.pipe(Schema.brand("ThreadId"));

export type ThreadId = typeof ThreadId.Type;

export const CommandId = Uuid7.pipe(Schema.brand("CommandId"));

export type CommandId = typeof CommandId.Type;

export const commandMintedAtMillis = (commandId: CommandId): number =>
  Number.parseInt(commandId.replaceAll("-", "").slice(0, 12), 16);

export const RequestId = OpaqueToken.pipe(Schema.brand("RequestId"));

export type RequestId = typeof RequestId.Type;

export const AttachmentId = OpaqueToken.pipe(Schema.brand("AttachmentId"));

export type AttachmentId = typeof AttachmentId.Type;

export const EntryId = PositiveInt.pipe(Schema.brand("EntryId"));

export type EntryId = typeof EntryId.Type;

export const ConversationId = PositiveInt.pipe(Schema.brand("ConversationId"));

export type ConversationId = typeof ConversationId.Type;

export const TaskId = PositiveInt.pipe(Schema.brand("TaskId"));

export type TaskId = typeof TaskId.Type;

export const SubmissionId = PositiveInt.pipe(Schema.brand("SubmissionId"));

export type SubmissionId = typeof SubmissionId.Type;

export const ApprovalId = OpaqueToken.pipe(Schema.brand("ApprovalId"));

export type ApprovalId = typeof ApprovalId.Type;

export const RunId = PositiveInt.pipe(Schema.brand("RunId"));

export type RunId = typeof RunId.Type;
