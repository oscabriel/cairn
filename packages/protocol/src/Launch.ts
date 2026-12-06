import { Schema } from "effect";

import {
  CommandId,
  DisplayText,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";
import { ModelRef, ThinkingLevel } from "./Models.ts";
import { RuntimeMode } from "./Policy.ts";
import { TurnInput } from "./Thread.ts";

export const RootWorkspace = Schema.TaggedStruct("Root", {
  branch: Schema.OptionFromNullOr(TrimmedNonEmptyString),
});

export const ExistingWorktreeWorkspace = Schema.TaggedStruct(
  "ExistingWorktree",
  {
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  }
);

export const NewWorktreeWorkspace = Schema.TaggedStruct("Worktree", {
  baseRef: TrimmedNonEmptyString,
  branch: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  startFromOrigin: Schema.Boolean,
});

export const WorkspaceStrategy = Schema.Union([
  RootWorkspace,
  ExistingWorktreeWorkspace,
  NewWorktreeWorkspace,
]);

export type WorkspaceStrategy = typeof WorkspaceStrategy.Type;

export const ThreadLaunchInput = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.OptionFromNullOr(DisplayText),
  model: ModelRef,
  thinkingLevel: ThinkingLevel,
  runtimeMode: RuntimeMode,
  workspace: WorkspaceStrategy,
  initialMessage: TurnInput,
  replaces: Schema.optionalKey(ThreadId),
});

export type ThreadLaunchInput = typeof ThreadLaunchInput.Type;

export const ThreadLaunchResult = Schema.Struct({
  threadId: ThreadId,
  resumed: Schema.Boolean,
});

export type ThreadLaunchResult = typeof ThreadLaunchResult.Type;
