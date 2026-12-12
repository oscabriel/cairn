import { Schema } from "effect";

export const CONTENT_SEARCH_LIMIT = 200;

export const ContentSearchOptions = Schema.Struct({
  caseSensitive: Schema.Boolean,
  wholeWord: Schema.Boolean,
  regex: Schema.Boolean,
});

export type ContentSearchOptions = typeof ContentSearchOptions.Type;

export const ContentSearchRequest = Schema.Struct({
  text: Schema.String,
  options: ContentSearchOptions,
  limit: Schema.Int,
});

export type ContentSearchRequest = typeof ContentSearchRequest.Type;

export const ContentRange = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
});

export type ContentRange = typeof ContentRange.Type;

export const ContentMatch = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  text: Schema.String,
  ranges: Schema.Array(ContentRange),
});

export type ContentMatch = typeof ContentMatch.Type;

export const ContentSearchResult = Schema.Struct({
  matches: Schema.Array(ContentMatch),
  truncated: Schema.Boolean,
});

export type ContentSearchResult = typeof ContentSearchResult.Type;

const flag = (on: boolean): string => (on ? "1" : "0");

export const contentSearchQuery = (request: ContentSearchRequest): string =>
  [
    `q=${encodeURIComponent(request.text)}`,
    `case=${flag(request.options.caseSensitive)}`,
    `word=${flag(request.options.wholeWord)}`,
    `regex=${flag(request.options.regex)}`,
    `limit=${String(request.limit)}`,
  ].join("&");
