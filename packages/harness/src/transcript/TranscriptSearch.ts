import { NonNegativeInt } from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Array as Arr, Option, Predicate, Schema } from "effect";

import { projectEntry } from "./TranscriptProjection.ts";
import type { TranscriptItem } from "./TranscriptProjection.ts";

export const ThreadFindMatch = Schema.Struct({
  offset: NonNegativeInt,
  entryId: NonNegativeInt,
  count: NonNegativeInt,
});

export type ThreadFindMatch = typeof ThreadFindMatch.Type;

export const ThreadFindResult = Schema.Struct({
  total: NonNegativeInt,
  matches: Schema.Array(ThreadFindMatch),
  truncated: Schema.Boolean,
});

export type ThreadFindResult = typeof ThreadFindResult.Type;

export const FIND_MATCH_LIMIT = 2000;

const NO_MATCHES: ThreadFindResult = {
  total: 0,
  matches: [],
  truncated: false,
};

interface JsonRecord {
  readonly [key: string]: Schema.Json;
}

const isRecord = (value: Schema.Json): value is JsonRecord =>
  Predicate.isObject(value) && !Arr.isArray(value);

const isJsonArray = (value: Schema.Json): value is ReadonlyArray<Schema.Json> =>
  Arr.isArray(value);

const blockText = (block: Schema.Json): ReadonlyArray<string> => {
  if (Predicate.isString(block)) {
    return block === "" ? [] : [block];
  }

  return isRecord(block) &&
    block.type === "text" &&
    Predicate.isString(block.text) &&
    block.text !== ""
    ? [block.text]
    : [];
};

const messageText = (message: Schema.Json): ReadonlyArray<string> => {
  if (Predicate.isString(message)) {
    return message === "" ? [] : [message];
  }

  if (!isRecord(message)) {
    return [];
  }

  const content = message.content ?? null;

  if (Predicate.isString(content)) {
    return content === "" ? [] : [content];
  }

  return isJsonArray(content) ? content.flatMap(blockText) : [];
};

const contentText = (content: Schema.Json): string => {
  if (Predicate.isString(content)) {
    return content;
  }

  return (isJsonArray(content) ? content : [content])
    .flatMap(messageText)
    .join("\n");
};

const dataField = (data: Schema.Json, field: string): Option.Option<string> =>
  isRecord(data) && Predicate.isString(data[field])
    ? Option.some(data[field])
    : Option.none();

const shownText = (item: TranscriptItem): string => {
  const fromContent = contentText(item.content);

  return fromContent === ""
    ? Option.getOrElse(dataField(item.data, "text"), () => "")
    : fromContent;
};

export const searchableTextOf = (
  item: TranscriptItem
): Option.Option<string> => {
  if (item.role === "user") {
    return Option.some(
      Option.getOrElse(dataField(item.data, "typed"), () => shownText(item))
    );
  }

  if (item.role === "assistant") {
    return Option.some(contentText(item.content));
  }

  return item.role === "notice" ? Option.some(shownText(item)) : Option.none();
};

export const needleOf = (query: string): string => query.trim().toLowerCase();

export const countOccurrences = (text: string, needle: string): number => {
  if (needle === "") {
    return 0;
  }

  const haystack = text.toLowerCase();
  let count = 0;
  let at = haystack.indexOf(needle);

  while (at !== -1) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }

  return count;
};

export const searchItems = (
  items: ReadonlyArray<TranscriptItem>,
  query: string,
  limit: number = FIND_MATCH_LIMIT
): ThreadFindResult => {
  const needle = needleOf(query);

  if (needle === "") {
    return NO_MATCHES;
  }

  const matches: Array<ThreadFindMatch> = [];
  let total = 0;
  let found = 0;

  for (const item of items) {
    const count = Option.match(searchableTextOf(item), {
      onNone: () => 0,
      onSome: (text) => countOccurrences(text, needle),
    });

    if (count > 0) {
      total += count;
      found += 1;

      if (matches.length < limit) {
        matches.push({ offset: item.offset, entryId: item.entryId, count });
      }
    }
  }

  return { total, matches, truncated: found > matches.length };
};

export const searchTranscript = (
  entries: ReadonlyArray<EntryRecord>,
  query: string,
  limit: number = FIND_MATCH_LIMIT
): ThreadFindResult =>
  needleOf(query) === ""
    ? NO_MATCHES
    : searchItems(
        entries.flatMap((entry, offset) =>
          Option.toArray(projectEntry(entry, offset))
        ),
        query,
        limit
      );
