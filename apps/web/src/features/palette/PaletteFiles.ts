import { Option, Schema } from "effect";

import type { PathEntry } from "../../queries/BrainWire.ts";
import type {
  ContentMatch,
  ContentRange,
} from "../../queries/ContentSearchWire.ts";
import type { CallFailure } from "../Describe.ts";
import { callFailureText } from "../Describe.ts";
import { PaletteTarget } from "./PaletteItems.ts";

export const PaletteMode = Schema.Literals(["command", "files", "contents"]);

export type PaletteMode = typeof PaletteMode.Type;

export type SearchMode = Exclude<PaletteMode, "command">;

export const ContentOption = Schema.Literals([
  "caseSensitive",
  "wholeWord",
  "regex",
]);

export type ContentOption = typeof ContentOption.Type;

export const FILE_PICKER_LIMIT = 40;

export const NO_THREAD_TEXT =
  "Open a thread with a folder to search its files.";

export interface PlacedPath {
  readonly name: string;
  readonly folder: string;
}

export interface PickRow {
  readonly key: string;
  readonly target: PaletteTarget;
}

export interface FileRow extends PickRow {
  readonly place: PlacedPath;
}

export interface MatchRow extends PickRow {
  readonly match: ContentMatch;
}

export interface MatchGroup {
  readonly path: string;
  readonly place: PlacedPath;
  readonly rows: ReadonlyArray<MatchRow>;
}

export interface MarkedText {
  readonly text: string;
  readonly marked: boolean;
}

export const placeOf = (path: string): PlacedPath => {
  const slash = path.lastIndexOf("/");

  return slash === -1
    ? { name: path, folder: "" }
    : { name: path.slice(slash + 1), folder: path.slice(0, slash) };
};

export const openFileTarget = (
  path: string,
  line: Option.Option<number>
): PaletteTarget => PaletteTarget.OpenFile({ path, line });

export const fileRowsOf = (
  entries: ReadonlyArray<PathEntry>
): ReadonlyArray<FileRow> =>
  entries
    .filter((entry) => entry.kind === "file")
    .map((entry) => ({
      key: `file:${entry.path}`,
      target: openFileTarget(entry.path, Option.none()),
      place: placeOf(entry.path),
    }));

export const matchGroupsOf = (
  matches: ReadonlyArray<ContentMatch>
): ReadonlyArray<MatchGroup> => {
  const byPath = new Map<string, Array<MatchRow>>();

  for (const [index, match] of matches.entries()) {
    const row: MatchRow = {
      key: `match:${String(index)}:${match.path}:${String(match.line)}`,
      target: openFileTarget(match.path, Option.some(match.line)),
      match,
    };
    const rows = byPath.get(match.path);

    if (rows === undefined) {
      byPath.set(match.path, [row]);
    } else {
      rows.push(row);
    }
  }

  return [...byPath].map(([path, rows]) => ({
    path,
    place: placeOf(path),
    rows,
  }));
};

const mergedRanges = (
  text: string,
  ranges: ReadonlyArray<ContentRange>
): ReadonlyArray<ContentRange> => {
  const clamped = ranges
    .map((range) => ({
      start: Math.max(0, Math.min(text.length, range.start)),
      end: Math.max(0, Math.min(text.length, range.end)),
    }))
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start);

  const merged: Array<ContentRange> = [];

  for (const range of clamped) {
    const last = merged.at(-1);

    if (last !== undefined && range.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, range.end),
      };
    } else {
      merged.push(range);
    }
  }

  return merged;
};

export const markedTextOf = (
  text: string,
  ranges: ReadonlyArray<ContentRange>
): ReadonlyArray<MarkedText> => {
  const pieces: Array<MarkedText> = [];
  let cursor = 0;

  for (const range of mergedRanges(text, ranges)) {
    if (range.start > cursor) {
      pieces.push({ text: text.slice(cursor, range.start), marked: false });
    }

    pieces.push({ text: text.slice(range.start, range.end), marked: true });
    cursor = range.end;
  }

  if (cursor < text.length || pieces.length === 0) {
    pieces.push({ text: text.slice(cursor), marked: false });
  }

  return pieces;
};

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;

export const contentSummaryOf = (
  matches: ReadonlyArray<ContentMatch>,
  truncated: boolean
): string => {
  const files = new Set(matches.map((match) => match.path)).size;
  const results = truncated
    ? `${matches.length.toLocaleString("en")}+ results`
    : counted(matches.length, "result", "results");

  return `${results} in ${counted(files, "file", "files")}`;
};

export const searchFailureText = (failure: CallFailure): string =>
  failure._tag === "BrainRequestFailed" && failure.reason === "refused"
    ? Option.getOrElse(failure.detail ?? Option.none(), () =>
        callFailureText(failure)
      )
    : callFailureText(failure);

export const modeAfterKey = (
  open: boolean,
  shown: PaletteMode,
  pressed: SearchMode
): Option.Option<PaletteMode> => {
  if (!open) {
    return Option.some(pressed);
  }

  return shown === pressed ? Option.none() : Option.some(pressed);
};
