import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Schema } from "effect";

export const CommandScope = Schema.Union([
  Schema.TaggedStruct("Thread", { threadId: ThreadId }),
  Schema.TaggedStruct("Project", { projectId: ProjectId }),
]);

export type CommandScope = typeof CommandScope.Type;
