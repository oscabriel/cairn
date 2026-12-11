import { Match, Option } from "effect";
import type { View } from "effect/ui";
import type { Html, Markdown } from "effect/ui/html";

import { htmlProse } from "./MarkdownHtml.ts";

export type TextDirection = "ltr" | "rtl";

interface OpenFence {
  readonly marker: string;
  readonly column: number;
}

const LONE_CARRIAGE_RETURN = /\r(?!\n|$)/u;

const CARRIAGE_RETURN = /\r$/u;

const LEADING_SPACE = /^[ \t]*/u;

const FENCE_OPEN = /^(?:`{3,}(?!.*`)|~{3,})/u;

const FENCE_CLOSE = /^(?:`{3,}|~{3,})(?=[ \t]*$)/u;

const LIST_MARKER = /^(?:[-*+]|(?<number>\d{1,9})[.)])(?=[ \t]|$)/u;

const HEADING = /^#{1,6}(?:[ \t]|$)/u;

const THEMATIC_BREAK =
  /^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/u;

const SETEXT_UNDERLINE = /^(?:=+|-+)[ \t]*$/u;

const DELIMITER_ROW =
  /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/u;

const QUOTE_AND_ITEM_MARKERS = /^(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+)*/u;

const DIRECTIVE_LINE = /^ {0,3}:::/mu;

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/u;

const RTL_LETTER =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

const LETTER = /\p{L}/u;

interface Scan {
  items: ReadonlyArray<number>;
  emptyItem: boolean;
  fence: Option.Option<OpenFence>;
  paragraph: boolean;
  quoted: boolean;
  table: boolean;
}

interface ListItemStart {
  readonly column: number;
  readonly content: string;
  readonly holdsBlocks: boolean;
}

const columnAfter = (start: number, space: string): number => {
  let column = start;

  for (const char of space) {
    column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  }

  return column;
};

const leadingSpace = (text: string): string =>
  LEADING_SPACE.exec(text)?.[0] ?? "";

const startsBlock = (rest: string): boolean =>
  rest.startsWith(">") ||
  HEADING.test(rest) ||
  FENCE_OPEN.test(rest) ||
  THEMATIC_BREAK.test(rest) ||
  LIST_MARKER.test(rest);

const quoteHoldsParagraph = (rest: string): boolean => {
  const inner = rest.replace(QUOTE_AND_ITEM_MARKERS, "").trimStart();

  return inner !== "" && !startsBlock(inner);
};

const closesFence = (
  rest: string,
  indent: number,
  fence: OpenFence
): boolean => {
  const marker = FENCE_CLOSE.exec(rest)?.[0] ?? "";

  return (
    indent <= 3 &&
    marker.startsWith(fence.marker.charAt(0)) &&
    marker.length >= fence.marker.length
  );
};

const listItemStart = (
  column: number,
  rest: string,
  interruptsParagraph: boolean
): Option.Option<ListItemStart> => {
  const marker = LIST_MARKER.exec(rest);

  if (marker === null) {
    return Option.none();
  }

  const after = rest.slice(marker[0].length);
  const content = after.trimStart();
  const markerEnd = column + marker[0].length;
  const contentColumn = columnAfter(markerEnd, leadingSpace(after));
  const holdsBlocks = content !== "" && contentColumn - markerEnd < 5;

  if (
    interruptsParagraph &&
    (content === "" || (marker.groups?.number ?? "1") !== "1")
  ) {
    return Option.none();
  }

  return Option.some({
    column: holdsBlocks ? contentColumn : markerEnd + 1,
    content,
    holdsBlocks,
  });
};

const enterBlocks = (
  scan: Scan,
  open: ReadonlyArray<number>,
  column: number,
  rest: string,
  continuing: boolean
): void => {
  const container = open.at(-1) ?? 0;
  const opener = FENCE_OPEN.exec(rest)?.[0];

  scan.items = open;

  if (column - container >= 4) {
    scan.paragraph = continuing;

    return;
  }

  if (rest.startsWith(">")) {
    scan.paragraph = quoteHoldsParagraph(rest);
    scan.quoted = true;

    return;
  }

  if (opener !== undefined) {
    scan.fence = Option.some({ marker: opener, column: container });

    return;
  }

  if (
    HEADING.test(rest) ||
    THEMATIC_BREAK.test(rest) ||
    (continuing && SETEXT_UNDERLINE.test(rest))
  ) {
    return;
  }

  const item = listItemStart(column, rest, continuing);

  if (Option.isNone(item)) {
    scan.table = continuing && DELIMITER_ROW.test(rest);
    scan.paragraph = !scan.table;
  } else if (item.value.holdsBlocks) {
    enterBlocks(
      scan,
      [...open, item.value.column],
      item.value.column,
      item.value.content,
      false
    );
  } else {
    scan.items = [...open, item.value.column];
    scan.emptyItem = item.value.content === "";
  }
};

const enterLine = (scan: Scan, column: number, rest: string): void => {
  const matched = scan.items.filter((item) => item <= column).length;
  const indent = column - (scan.items[matched - 1] ?? 0);
  const allMatched = matched === scan.items.length && !scan.quoted;
  const blockStarts = indent < 4 && startsBlock(rest);
  const lazy = scan.paragraph && !allMatched && !blockStarts;
  const tableRow = scan.table && allMatched && indent < 4 && !blockStarts;
  const continuing = scan.paragraph && allMatched;

  scan.emptyItem = false;

  if (lazy || tableRow) {
    return;
  }

  scan.paragraph = false;
  scan.quoted = false;
  scan.table = false;
  enterBlocks(scan, scan.items.slice(0, matched), column, rest, continuing);
};

const leaveBlankLine = (scan: Scan): void => {
  scan.items =
    scan.emptyItem && Option.isNone(scan.fence)
      ? scan.items.slice(0, -1)
      : scan.items;
  scan.emptyItem = false;
  scan.paragraph = false;
  scan.quoted = false;
  scan.table = false;
};

const readsFenceLine = (scan: Scan, column: number, rest: string): boolean => {
  if (Option.isNone(scan.fence) || column < scan.fence.value.column) {
    return false;
  }

  if (closesFence(rest, column - scan.fence.value.column, scan.fence.value)) {
    scan.fence = Option.none();
  }

  return true;
};

export const markdownBlocks = (text: string): ReadonlyArray<string> => {
  if (DIRECTIVE_LINE.test(text) || LONE_CARRIAGE_RETURN.test(text)) {
    return [text];
  }

  const scan: Scan = {
    items: [],
    emptyItem: false,
    fence: Option.none(),
    paragraph: false,
    quoted: false,
    table: false,
  };
  const blocks: Array<string> = [];
  let blockStart = 0;
  let lineStart = 0;
  let afterBlankLine = false;
  let holdsContent = false;
  let inList = false;

  for (const piece of text.split("\n")) {
    const line = piece.replace(CARRIAGE_RETURN, "");
    const space = leadingSpace(line);
    const column = columnAfter(0, space);
    const rest = line.slice(space.length);

    if (rest === "") {
      afterBlankLine = true;
      leaveBlankLine(scan);
    } else if (readsFenceLine(scan, column, rest)) {
      afterBlankLine = false;
    } else {
      const listItem = LIST_ITEM.test(line);
      const startsNewBlock: boolean =
        afterBlankLine && holdsContent && column === 0 && !(listItem && inList);

      if (startsNewBlock) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }

      inList = (inList && !startsNewBlock) || listItem;
      afterBlankLine = false;
      holdsContent = true;
      scan.fence = Option.none();
      enterLine(scan, column, rest);
    }

    lineStart += piece.length + 1;
  }

  blocks.push(text.slice(blockStart));

  return blocks;
};

export const textDirection = (text: string): Option.Option<TextDirection> =>
  Option.map(Option.fromNullishOr(LETTER.exec(text)?.[0]), (letter) =>
    RTL_LETTER.test(letter) ? "rtl" : "ltr"
  );

const proseOfInlines = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((inline) =>
      Match.valueTags(inline, {
        Text: ({ value }) => htmlProse(value),
        InlineCode: () => " ",
        HardBreak: () => " ",
        Image: ({ alt }) => alt,
        Emphasis: (inner) => proseOfInlines(inner.content),
        Strong: (inner) => proseOfInlines(inner.content),
        Strikethrough: (inner) => proseOfInlines(inner.content),
        Link: (inner) => proseOfInlines(inner.content),
      })
    )
    .join("");

const proseOfBlock = (block: Markdown.Block): string =>
  Match.valueTags(block, {
    Paragraph: ({ content }) => proseOfInlines(content),
    Heading: ({ content }) => proseOfInlines(content),
    Blockquote: ({ blocks }) => blocks.map(proseOfBlock).join(" "),
    Island: ({ blocks }) => blocks.map(proseOfBlock).join(" "),
    List: ({ items }) =>
      items
        .flatMap((item) => item.blocks)
        .map(proseOfBlock)
        .join(" "),
    Table: ({ bodyRows, headerRow }) =>
      [headerRow, ...bodyRows]
        .flatMap((row) => row.cells)
        .map((cell) => proseOfInlines(cell.content))
        .join(" "),
    CodeBlock: () => " ",
    ThematicBreak: () => " ",
  });

export const documentDirection = (
  document: Markdown.Document
): Option.Option<TextDirection> =>
  textDirection(document.blocks.map(proseOfBlock).join(" "));

export const markdownBlockViews = <Msg, R>(
  h: Html.H<Msg>,
  documents: ReadonlyArray<Markdown.Document>,
  streaming: boolean,
  render: (document: Markdown.Document) => ReadonlyArray<View.Content<Msg, R>>
) =>
  documents.flatMap((document, index) =>
    document.blocks.length === 0
      ? []
      : [
          h.div
            .key(String(index))
            .attrs({
              "data-slot": "markdown-block",
              dir: Option.getOrUndefined(documentDirection(document)),
              "data-entering": streaming ? "true" : undefined,
            })
            .class("chat-markdown-block")
            .children(render(document)),
        ]
  );
