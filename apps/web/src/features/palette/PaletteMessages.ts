import type { ThreadId } from "@cairn/domain/Ids";
import { Option } from "effect";

import type { ContentRange } from "../../queries/ContentSearchWire.ts";
import { searchableThreadQuery } from "../../queries/ThreadSearchWire.ts";
import type {
  MessageSource,
  ThreadSearchHit,
} from "../../queries/ThreadSearchWire.ts";
import { titleOr } from "../Describe.ts";
import type { PickRow } from "./PaletteFiles.ts";
import { PaletteTarget } from "./PaletteItems.ts";
import type { PaletteSection } from "./PaletteItems.ts";

export const MESSAGES_HEADING = "Messages";

export const UNTITLED_THREAD = "Untitled thread";

export interface MessageRow extends PickRow {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly place: string;
  readonly excerpt: Option.Option<MessageExcerpt>;
}

export interface MessageExcerpt {
  readonly speaker: string;
  readonly source: MessageSource;
  readonly text: string;
  readonly ranges: ReadonlyArray<ContentRange>;
}

const SPEAKER: Readonly<Record<MessageSource, string>> = {
  user: "You",
  assistant: "Agent",
  notice: "Note",
};

const WHITESPACE = /\s+/gu;

export const queryRangesOf = (
  text: string,
  query: string
): ReadonlyArray<ContentRange> => {
  const needle = searchableThreadQuery(query)
    .toLowerCase()
    .replaceAll(WHITESPACE, " ");
  const haystack = text.toLowerCase();
  const ranges: Array<ContentRange> = [];

  if (needle === "") {
    return ranges;
  }

  let at = haystack.indexOf(needle);

  while (at !== -1) {
    ranges.push({ start: at, end: at + needle.length });
    at = haystack.indexOf(needle, at + needle.length);
  }

  return ranges;
};

export const listedThreadsOf = (
  sections: ReadonlyArray<PaletteSection>
): ReadonlySet<ThreadId> =>
  new Set(
    sections.flatMap((section) =>
      section.items.flatMap((item) =>
        item.target._tag === "OpenThread" ? [item.target.threadId] : []
      )
    )
  );

const placeOf = (hit: ThreadSearchHit): string => {
  const project = Option.getOrElse(hit.projectTitle, () => "");
  const matches = Option.match(hit.message, {
    onNone: () => (hit.titleMatch ? "Title matches" : ""),
    onSome: ({ matchingMessages }) =>
      matchingMessages === 1
        ? "1 matching message"
        : `${matchingMessages.toLocaleString("en")} matching messages`,
  });

  return [project, matches].filter((part) => part !== "").join(" · ");
};

export const messageRowsOf = (
  hits: ReadonlyArray<ThreadSearchHit>,
  listed: ReadonlySet<ThreadId>,
  query: string
): ReadonlyArray<MessageRow> =>
  hits
    .filter((hit) => Option.isSome(hit.message) || !listed.has(hit.threadId))
    .map((hit) => ({
      key: `message:${hit.threadId}`,
      threadId: hit.threadId,
      label: titleOr(hit.title, titleOr(hit.projectTitle, UNTITLED_THREAD)),
      place: placeOf(hit),
      excerpt: Option.map(hit.message, (message) => ({
        speaker: SPEAKER[message.source],
        source: message.source,
        text: message.snippet,
        ranges: queryRangesOf(message.snippet, query),
      })),
      target: Option.match(hit.message, {
        onNone: () => PaletteTarget.OpenThread({ threadId: hit.threadId }),
        onSome: (message) =>
          PaletteTarget.OpenThreadAt({
            threadId: hit.threadId,
            query: searchableThreadQuery(query),
            entryId: message.entryId,
            offset: message.offset,
          }),
      }),
    }));
