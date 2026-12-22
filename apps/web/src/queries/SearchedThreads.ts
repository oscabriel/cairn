import {
  THREAD_SEARCH_MAX_LENGTH,
  THREAD_SEARCH_MIN_LENGTH,
  THREAD_SEARCH_PATH,
  ThreadSearchResult,
} from "@cairn/domain/wire/ThreadSearch";
import { Schema } from "effect";

export const THREAD_SEARCH_LIMIT = 20;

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
