import { Match, Option } from "effect";
import type { View } from "effect/ui";
import type { Html, Markdown } from "effect/ui/html";

export type TextDirection = "ltr" | "rtl";

const FENCE_OPEN = /^ {0,3}(?<marker>`{3,}(?=[^`]*$)|~{3,})/u;

const FENCE_CLOSE = /^ {0,3}(?<marker>`{3,}|~{3,})[ \t]*$/u;

const BLANK_LINE = /^[ \t\r]*$/u;

const DIRECTIVE_LINE = /^ {0,3}:::/mu;

const INDENTED = /^[ \t]/u;

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/u;

const RTL_LETTER =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

const LETTER = /\p{L}/u;

const fenceOpenedBy = (line: string): Option.Option<string> =>
  Option.fromNullishOr(FENCE_OPEN.exec(line)?.groups?.marker);

const closesFence = (line: string, opener: string): boolean => {
  const marker = FENCE_CLOSE.exec(line)?.groups?.marker ?? "";

  return marker.startsWith(opener.charAt(0)) && marker.length >= opener.length;
};

export const markdownBlocks = (text: string): ReadonlyArray<string> => {
  if (DIRECTIVE_LINE.test(text)) {
    return [text];
  }

  const blocks: Array<string> = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: Option.Option<string> = Option.none();
  let afterBlankLine = false;
  let holdsContent = false;
  let inList = false;

  for (const line of text.split("\n")) {
    if (Option.isSome(fence)) {
      if (closesFence(line, fence.value)) {
        fence = Option.none();
      }
    } else if (BLANK_LINE.test(line)) {
      afterBlankLine = true;
    } else {
      const listItem = LIST_ITEM.test(line);
      const startsBlock: boolean =
        afterBlankLine &&
        holdsContent &&
        !INDENTED.test(line) &&
        !(listItem && inList);

      if (startsBlock) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }

      inList = (inList && !startsBlock) || listItem;
      afterBlankLine = false;
      holdsContent = true;
      fence = fenceOpenedBy(line);
    }

    lineStart += line.length + 1;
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
        Text: ({ value }) => value,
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
