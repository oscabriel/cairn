import { Duration, Schema } from "effect";

import {
  CommandId,
  DisplayText,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ModelRef } from "./Models.ts";

export const ProjectCreate = Schema.TaggedStruct("ProjectCreate", {
  commandId: CommandId,
  workspaceRoot: TrimmedNonEmptyString,
  title: Schema.OptionFromNullOr(DisplayText),
});

export const ProjectUpdate = Schema.TaggedStruct("ProjectUpdate", {
  commandId: CommandId,
  projectId: ProjectId,
  title: Schema.OptionFromOptionalKey(DisplayText),
  defaultModel: Schema.OptionFromOptionalKey(Schema.OptionFromNullOr(ModelRef)),
});

export const ProjectDelete = Schema.TaggedStruct("ProjectDelete", {
  commandId: CommandId,
  projectId: ProjectId,
});

export const ThreadRename = Schema.TaggedStruct("ThreadRename", {
  commandId: CommandId,
  threadId: ThreadId,
  title: DisplayText.check(Schema.isMinLength(1)),
});

export const ThreadVisit = Schema.TaggedStruct("ThreadVisit", {
  commandId: CommandId,
  threadId: ThreadId,
  at: Schema.DateTimeUtc,
});

export const ThreadMarkUnread = Schema.TaggedStruct("ThreadMarkUnread", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadArchive = Schema.TaggedStruct("ThreadArchive", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadUnarchive = Schema.TaggedStruct("ThreadUnarchive", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadDelete = Schema.TaggedStruct("ThreadDelete", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadClear = Schema.TaggedStruct("ThreadClear", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ShellCommand = Schema.Union([
  ProjectCreate,
  ProjectUpdate,
  ProjectDelete,
  ThreadRename,
  ThreadVisit,
  ThreadMarkUnread,
  ThreadArchive,
  ThreadUnarchive,
  ThreadDelete,
  ThreadClear,
]);

export type ShellCommand = typeof ShellCommand.Type;

export const DispatchResult = Schema.Struct({
  sequence: NonNegativeInt,
});

export type DispatchResult = typeof DispatchResult.Type;

export const SHELL_COMMAND_RESEND_WINDOW = Duration.days(7);
