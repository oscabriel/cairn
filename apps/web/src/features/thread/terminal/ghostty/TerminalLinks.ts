import { Option } from "effect";

import { CELL_WIDE } from "./GhosttyCore.ts";
import type { CellRange, GhosttyCell, GhosttyRow } from "./GhosttyCore.ts";

export interface TerminalLink {
  readonly text: string;
  readonly range: CellRange;
}

export interface LinkMatch {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Segment {
  readonly row: number;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface WrappedLine {
  readonly text: string;
  readonly segments: ReadonlyArray<Segment>;
}

const URL_PATTERN = /https?:\/\/[^\s"'`<>]+/giu;

const TRAILING_PUNCTUATION = /(?<![.,;:!?])[.,;:!?]+$/u;

const EMPHASIS_TAIL = /[*_~]+$/u;

const CLOSERS: ReadonlyArray<readonly [string, string]> = [
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
];

const countOf = (text: string, character: string): number =>
  text.split(character).length - 1;

export const trimLinkTail = (raw: string): string => {
  let text = raw.replace(EMPHASIS_TAIL, "").replace(TRAILING_PUNCTUATION, "");
  let peeled = true;

  while (peeled && text.length > 0) {
    peeled = false;

    const last = text.at(-1);
    const pair = CLOSERS.find(([, close]) => close === last);

    if (pair !== undefined && countOf(text, pair[1]) > countOf(text, pair[0])) {
      text = text.slice(0, -1).replace(TRAILING_PUNCTUATION, "");
      peeled = true;
    }
  }

  return text;
};

export const extractUrls = (line: string): ReadonlyArray<LinkMatch> =>
  Array.from(line.matchAll(URL_PATTERN), (match) => {
    const text = trimLinkTail(match[0]);

    return { text, start: match.index, end: match.index + text.length };
  }).filter((match) => /^https?:\/\/[^/\s]/iu.test(match.text));

const cellText = (cell: GhosttyCell): string =>
  cell.wide === CELL_WIDE.spacerTail || cell.wide === CELL_WIDE.spacerHead
    ? ""
    : cell.text || " ";

const rowText = (row: GhosttyRow, trimRight: boolean): string => {
  const text = row.cells.map(cellText).join("");

  return trimRight ? text.trimEnd() : text;
};

const columnOffset = (row: GhosttyRow, column: number): number =>
  row.cells
    .slice(0, column)
    .reduce((offset, cell) => offset + cellText(cell).length, 0);

const columnAtOffset = (row: GhosttyRow, offset: number): number => {
  let reached = 0;

  for (const [column, cell] of row.cells.entries()) {
    reached += cellText(cell).length;

    if (offset < reached) {
      return column;
    }
  }

  return Math.max(0, row.cells.length - 1);
};

export const wrappedLineAt = (
  rows: ReadonlyArray<GhosttyRow>,
  rowIndex: number
): Option.Option<WrappedLine> => {
  if (rows[rowIndex] === undefined) {
    return Option.none();
  }

  let first = rowIndex;

  while (first > 0 && rows[first]?.isWrapContinuation === true) {
    first -= 1;
  }

  const segments: Array<Segment> = [];
  const texts: Array<string> = [];
  let index = first;
  let start = 0;

  while (index < rows.length) {
    const row = rows[index];

    if (row === undefined) {
      break;
    }

    const continues = rows[index + 1]?.isWrapContinuation === true;
    const text = rowText(row, !continues);

    segments.push({
      row: index,
      startIndex: start,
      endIndex: start + text.length,
    });
    texts.push(text);
    start += text.length;

    if (!continues) {
      break;
    }

    index += 1;
  }

  return Option.some({ text: texts.join(""), segments });
};

const segmentHolding = (
  line: WrappedLine,
  offset: number
): Option.Option<Segment> =>
  Option.fromUndefinedOr(
    line.segments.find(
      (segment) => offset >= segment.startIndex && offset < segment.endIndex
    )
  );

const rangeOf = (
  rows: ReadonlyArray<GhosttyRow>,
  line: WrappedLine,
  match: LinkMatch
): Option.Option<CellRange> =>
  Option.flatMap(
    Option.all({
      first: segmentHolding(line, match.start),
      last: segmentHolding(line, match.end - 1),
    }),
    ({ first, last }) => {
      const startRow = rows[first.row];
      const endRow = rows[last.row];

      if (startRow === undefined || endRow === undefined) {
        return Option.none();
      }

      const endColumn = columnAtOffset(endRow, match.end - 1 - last.startIndex);
      const coversWideTail =
        endRow.cells[endColumn + 1]?.wide === CELL_WIDE.spacerTail;

      return Option.some({
        start: {
          x: columnAtOffset(startRow, match.start - first.startIndex),
          y: first.row,
        },
        end: { x: coversWideTail ? endColumn + 1 : endColumn, y: last.row },
      });
    }
  );

export const linkAt = (
  rows: ReadonlyArray<GhosttyRow>,
  rowIndex: number,
  column: number
): Option.Option<TerminalLink> =>
  Option.flatMap(wrappedLineAt(rows, rowIndex), (line) => {
    const [firstSegment] = line.segments;
    const lastSegment = line.segments.at(-1);
    const segment = line.segments.find((held) => held.row === rowIndex);
    const row = rows[rowIndex];

    if (
      firstSegment === undefined ||
      segment === undefined ||
      row === undefined ||
      rows[firstSegment.row]?.isWrapContinuation === true
    ) {
      return Option.none();
    }

    const continuesBelow =
      lastSegment !== undefined && rows[lastSegment.row]?.wrapsToNext === true;
    const hitColumn =
      row.cells[column]?.wide === CELL_WIDE.spacerTail ? column - 1 : column;
    const offset = segment.startIndex + columnOffset(row, hitColumn);
    const match = extractUrls(line.text).find(
      (found) => offset >= found.start && offset < found.end
    );

    if (
      match === undefined ||
      (match.end === line.text.length && continuesBelow)
    ) {
      return Option.none();
    }

    return Option.map(rangeOf(rows, line, match), (range) => ({
      text: match.text,
      range,
    }));
  });

export const sameLink = (
  left: Option.Option<TerminalLink>,
  right: Option.Option<TerminalLink>
): boolean =>
  Option.match(left, {
    onNone: () => Option.isNone(right),
    onSome: (held) =>
      Option.exists(
        right,
        (other) =>
          other.text === held.text &&
          other.range.start.x === held.range.start.x &&
          other.range.start.y === held.range.start.y &&
          other.range.end.x === held.range.end.x &&
          other.range.end.y === held.range.end.y
      ),
  });
