import { Schema } from "effect";

import { ProjectId, ThreadId } from "../Ids.ts";
import { NonNegativeInt, Title } from "../Types.ts";

export const THREAD_SEARCH_PATH = "/api/search/threads";

export const THREAD_SEARCH_MIN_LENGTH = 2;

export const THREAD_SEARCH_MAX_LENGTH = 200;

export const MessageSource = Schema.Literals(["user", "assistant", "notice"]);

export type MessageSource = typeof MessageSource.Type;

export const MessageHit = Schema.Struct({
  entryId: NonNegativeInt,
  offset: NonNegativeInt,
  source: MessageSource,
  snippet: Schema.String,
  matchingMessages: NonNegativeInt,
});

export type MessageHit = typeof MessageHit.Type;

export const ThreadSearchHit = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.OptionFromNullOr(Title),
  projectTitle: Schema.OptionFromNullOr(Title),
  titleMatch: Schema.Boolean,
  message: Schema.OptionFromNullOr(MessageHit),
});

export type ThreadSearchHit = typeof ThreadSearchHit.Type;

export const ThreadSearchResult = Schema.Struct({
  hits: Schema.Array(ThreadSearchHit),
  partial: Schema.Boolean,
});

export type ThreadSearchResult = typeof ThreadSearchResult.Type;
