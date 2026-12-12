import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import { Schema } from "effect";

export const THREAD_SEARCH_MIN_LENGTH = 2;

export const THREAD_SEARCH_MAX_LENGTH = 200;

export const THREAD_SEARCH_LIMIT = 20;

export const THREAD_SEARCH_PATH = "/api/search/threads";

export const MessageSource = Schema.Literals(["user", "assistant", "notice"]);

export type MessageSource = typeof MessageSource.Type;

export const MessageHit = Schema.Struct({
  entryId: Schema.Int,
  offset: Schema.Int,
  source: MessageSource,
  snippet: Schema.String,
  matchingMessages: Schema.Int,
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

export const SearchedThreads = Schema.Struct({
  text: Schema.String,
  ...ThreadSearchResult.fields,
});

export type SearchedThreads = typeof SearchedThreads.Type;

export const searchableThreadQuery = (text: string): string =>
  text.trim().slice(0, THREAD_SEARCH_MAX_LENGTH);

export const isThreadSearchable = (text: string): boolean =>
  searchableThreadQuery(text).length >= THREAD_SEARCH_MIN_LENGTH;

export const threadSearchPath = (query: string, limit: number): string =>
  `${THREAD_SEARCH_PATH}?q=${encodeURIComponent(searchableThreadQuery(query))}&limit=${String(limit)}`;
