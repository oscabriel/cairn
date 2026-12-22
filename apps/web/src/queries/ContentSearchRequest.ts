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

const flag = (on: boolean): string => (on ? "1" : "0");

export const contentSearchQuery = (request: ContentSearchRequest): string =>
  [
    `q=${encodeURIComponent(request.text)}`,
    `case=${flag(request.options.caseSensitive)}`,
    `word=${flag(request.options.wholeWord)}`,
    `regex=${flag(request.options.regex)}`,
    `limit=${String(request.limit)}`,
  ].join("&");
