import type { TranscriptItem } from "@cairn/domain/wire/Transcript";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Array as Arr, Option, Predicate, Schema } from "effect";

import { projectEntry } from "./TranscriptProjection.ts";

export const ThreadReadView = Schema.Literals(["messages", "activity"]);

export type ThreadReadView = typeof ThreadReadView.Type;

export const THREAD_READ_DEFAULT_LIMIT = 10;

export const THREAD_READ_MAX_LIMIT = 100;

export const THREAD_READ_DEFAULT_ITEM_CHARS = 500;

export const THREAD_READ_MAX_ITEM_CHARS = 20_000;

export const THREAD_READ_BUDGET = 30_000;

export const TOOL_CALL_SUMMARY_LIMIT = 200;

export const FROM_THE_START = -1;

export type ToolResultText = "whole" | "summary";

const USER_FROM = "user";

export interface PageRequest {
  readonly view: ThreadReadView;
  readonly toolResults: ToolResultText;
  readonly before: Option.Option<number>;
  readonly after: Option.Option<number>;
  readonly item: Option.Option<number>;
  readonly textOffset: number;
  readonly limit: number;
  readonly maxCharsPerItem: number;
  readonly budget: number;
}

export interface PageItem {
  readonly position: number;
  readonly label: string;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

export interface ThreadPage {
  readonly view: ThreadReadView;
  readonly total: number;
  readonly oneItem: boolean;
  readonly items: ReadonlyArray<PageItem>;
  readonly earlier: Option.Option<number>;
  readonly later: Option.Option<number>;
  readonly missingItem: Option.Option<number>;
}

interface ReadableItem {
  readonly position: number;
  readonly label: string;
  readonly text: string;
}

interface JsonRecord {
  readonly [key: string]: Schema.Json;
}

const isRecord = (value: Schema.Json): value is JsonRecord =>
  Predicate.isObject(value) && !Arr.isArray(value);

const isJsonArray = (value: Schema.Json): value is ReadonlyArray<Schema.Json> =>
  Arr.isArray(value);

const WHITESPACE = /\s+/gu;

const field = (value: Schema.Json, key: string): Option.Option<string> =>
  isRecord(value) && Predicate.isString(value[key])
    ? Option.some(value[key])
    : Option.none();

const listOf = (value: Schema.Json): ReadonlyArray<Schema.Json> => {
  if (isJsonArray(value)) {
    return value;
  }

  return value === null ? [] : [value];
};

const blocksOf = (message: Schema.Json): ReadonlyArray<Schema.Json> => {
  if (!isRecord(message)) {
    return listOf(message);
  }

  const content = message.content ?? null;

  return Predicate.isString(content) ? [content] : listOf(content);
};

const oneLine = (text: string, limit: number): string => {
  const flat = text.replaceAll(WHITESPACE, " ").trim();

  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

export const toolCallSummary = (block: JsonRecord): string => {
  const name = Option.getOrElse(field(block, "name"), () => "tool");
  const args = block.arguments ?? null;

  return `→ ${name} ${oneLine(JSON.stringify(args), TOOL_CALL_SUMMARY_LIMIT)}`;
};

const blockLines = (
  block: Schema.Json,
  withCalls: boolean
): ReadonlyArray<string> => {
  if (Predicate.isString(block)) {
    return block === "" ? [] : [block];
  }

  if (!isRecord(block)) {
    return [];
  }

  if (block._tag === "ImageRef" || block.type === "image") {
    return ["[image]"];
  }

  if (block.type === "text") {
    return Option.match(field(block, "text"), {
      onNone: () => [],
      onSome: (text) => (text === "" ? [] : [text]),
    });
  }

  return block.type === "toolCall" && withCalls ? [toolCallSummary(block)] : [];
};

const messagesText = (content: Schema.Json, withCalls: boolean): string =>
  listOf(content)
    .flatMap(blocksOf)
    .flatMap((block) => blockLines(block, withCalls))
    .join("\n");

const shownText = (item: TranscriptItem): string => {
  const fromContent = messagesText(item.content, false);

  return fromContent === ""
    ? Option.getOrElse(field(item.data, "text"), () => "")
    : fromContent;
};

const toolResultLabel = (
  item: TranscriptItem,
  toolResults: ToolResultText
): string => {
  const message = listOf(item.content).find(isRecord);
  const name = Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(message), (found) =>
      field(found, "toolName")
    ),
    () => "tool"
  );
  const failed =
    message !== undefined && isRecord(message) && message.isError === true;
  const marks = [
    ...(failed ? ["error"] : []),
    ...(toolResults === "summary" ? ["summary"] : []),
  ];

  return marks.length === 0
    ? `tool result: ${name}`
    : `tool result: ${name} (${marks.join(", ")})`;
};

const toolResultText = (
  item: TranscriptItem,
  toolResults: ToolResultText
): string => {
  const text = messagesText(item.content, false);

  return toolResults === "summary"
    ? oneLine(text, TOOL_CALL_SUMMARY_LIMIT)
    : text;
};

const compactionText = (item: TranscriptItem): string =>
  Option.match(field(item.data, "error"), {
    onSome: (error) => `The context could not be compacted: ${error}`,
    onNone: () =>
      Option.getOrElse(
        Option.orElse(field(item.data, "summary"), () =>
          Option.liftPredicate(shownText(item), (text) => text !== "")
        ),
        () => "The earlier context was compacted here."
      ),
  });

const userLabel = (item: TranscriptItem): string =>
  item.from === null || item.from === USER_FROM ? USER_FROM : item.from;

const userText = (item: TranscriptItem): string =>
  Option.getOrElse(field(item.data, "typed"), () => shownText(item));

const readable = (
  item: TranscriptItem,
  view: ThreadReadView,
  toolResults: ToolResultText
): Option.Option<ReadableItem> => {
  const at = (label: string, text: string): Option.Option<ReadableItem> =>
    Option.some({ position: item.offset, label, text });

  switch (item.role) {
    case "user": {
      return at(userLabel(item), userText(item));
    }
    case "assistant": {
      const text = messagesText(item.content, view === "activity");

      return view === "messages" && text === ""
        ? Option.none()
        : at("assistant", text);
    }
    case "brain_input": {
      return at("brain input", shownText(item));
    }
    case "notice": {
      return view === "activity"
        ? at("notice", shownText(item))
        : Option.none();
    }
    case "note": {
      return view === "activity" ? at("note", shownText(item)) : Option.none();
    }
    case "tool_result": {
      return view === "activity"
        ? at(
            toolResultLabel(item, toolResults),
            toolResultText(item, toolResults)
          )
        : Option.none();
    }
    case "compaction": {
      return view === "activity"
        ? at("compaction", compactionText(item))
        : Option.none();
    }
    case "reset": {
      return view === "activity"
        ? at("reset", "The conversation's context was reset here.")
        : Option.none();
    }
    case "other": {
      return Option.none();
    }
    default: {
      return item.role satisfies never;
    }
  }
};

export const readableItems = (
  entries: ReadonlyArray<EntryRecord>,
  view: ThreadReadView,
  toolResults: ToolResultText
): ReadonlyArray<ReadableItem> =>
  entries.flatMap((entry, offset) =>
    Option.toArray(
      Option.flatMap(projectEntry(entry, offset), (item) =>
        readable(item, view, toolResults)
      )
    )
  );

const LAST_SINGLE_UNIT = 0xff_ff;

const keepsPair = (text: string, end: number): number =>
  end > 0 &&
  end < text.length &&
  (text.codePointAt(end - 1) ?? 0) > LAST_SINGLE_UNIT
    ? end - 1
    : end;

const cutItem = (
  item: ReadableItem,
  from: number,
  maxChars: number
): PageItem => {
  const start = Math.min(Math.max(0, from), item.text.length);
  const end = keepsPair(
    item.text,
    Math.min(item.text.length, start + maxChars)
  );

  return {
    position: item.position,
    label: item.label,
    text: item.text.slice(start, end),
    start,
    end,
    length: item.text.length,
  };
};

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, Math.trunc(value)));

export const itemCost = (item: PageItem): number =>
  item.text.length + item.label.length + 160;

const withinBudget = (
  items: ReadonlyArray<PageItem>,
  budget: number,
  keepNewest: boolean
): ReadonlyArray<PageItem> => {
  const ordered = keepNewest ? items.toReversed() : items;
  const kept: Array<PageItem> = [];
  let spent = 0;

  for (const item of ordered) {
    const cost = itemCost(item);

    if (kept.length > 0 && spent + cost > budget) {
      break;
    }

    kept.push(item);
    spent += cost;
  }

  return keepNewest ? kept.toReversed() : kept;
};

export const pageOf = (
  entries: ReadonlyArray<EntryRecord>,
  request: PageRequest
): ThreadPage => {
  const all = readableItems(entries, request.view, request.toolResults);
  const maxChars = clamp(
    request.maxCharsPerItem,
    1,
    THREAD_READ_MAX_ITEM_CHARS
  );
  const base = {
    view: request.view,
    total: all.length,
    oneItem: Option.isSome(request.item),
    earlier: Option.none<number>(),
    later: Option.none<number>(),
    missingItem: Option.none<number>(),
  };

  if (Option.isSome(request.item)) {
    const position = request.item.value;
    const found = all.find((item) => item.position === position);

    return found === undefined
      ? { ...base, items: [], missingItem: Option.some(position) }
      : { ...base, items: [cutItem(found, request.textOffset, maxChars)] };
  }

  const limit = clamp(request.limit, 1, THREAD_READ_MAX_LIMIT);
  const after = Option.getOrElse(request.after, () => FROM_THE_START);
  const before = Option.getOrElse(
    request.before,
    () => Number.POSITIVE_INFINITY
  );
  const inRange = all.filter(
    (item) => item.position > after && item.position < before
  );
  const newestFirst =
    Option.isSome(request.before) || Option.isNone(request.after);
  const chosen = newestFirst ? inRange.slice(-limit) : inRange.slice(0, limit);
  const items = withinBudget(
    chosen.map((item) => cutItem(item, 0, maxChars)),
    request.budget,
    newestFirst
  );
  const lowest = Option.getOrElse(
    Option.map(Arr.head(items), (item) => item.position),
    () => after + 1
  );
  const highest = Option.match(Arr.last(items), {
    onNone: () => before - 1,
    onSome: (item) => item.position,
  });

  return {
    ...base,
    items,
    earlier: all.some((item) => item.position < lowest)
      ? Option.some(lowest)
      : Option.none(),
    later:
      Number.isFinite(highest) && all.some((item) => item.position > highest)
        ? Option.some(highest)
        : Option.none(),
  };
};
