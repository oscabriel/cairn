import type { ThreadId } from "@cairn/domain/Ids";
import { Schema } from "effect";

export const ThreadSkillListing = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
});

export type ThreadSkillListing = typeof ThreadSkillListing.Type;

export const ThreadToolsListing = Schema.Struct({
  skills: Schema.Array(ThreadSkillListing),
  runsOnPeer: Schema.Boolean,
});

export type ThreadToolsListing = typeof ThreadToolsListing.Type;

export const threadToolsPath = (threadId: ThreadId): string =>
  `/api/threads/${encodeURIComponent(threadId)}/tools`;
