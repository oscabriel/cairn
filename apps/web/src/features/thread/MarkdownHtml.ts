import { isInsideRanges, literalSpans } from "@cairn/domain/SkillMentions";
import { Match, Option, Predicate } from "effect";
import type { View } from "effect/ui";
import type { Html, Markdown } from "effect/ui/html";

import { FOCUS_RING, classNames } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";

export const InlineTag = ["kbd", "sub", "sup", "mark"] as const;

export type InlineTag = (typeof InlineTag)[number];

export type InlineElement = {
  readonly [Tag in InlineTag]: {
    readonly _tag: Tag;
    readonly parts: ReadonlyArray<HtmlPart>;
  };
}[InlineTag];

export interface LineBreak {
  readonly _tag: "Break";
}

export type HtmlPart = string | InlineElement | LineBreak;

type DetailsToken =
  | "open"
  | "openShown"
  | "close"
  | "summaryOpen"
  | "summaryClose";

type DetailsPhase = "start" | "summary" | "body";

interface DetailsFrame {
  readonly shown: boolean;
  readonly blocks: Array<Markdown.Block>;
  readonly summary: Array<Markdown.Inline>;
  phase: DetailsPhase;
}

type Piece =
  | { readonly _tag: "Inline"; readonly inline: Markdown.Inline }
  | {
      readonly _tag: "Token";
      readonly token: DetailsToken;
      readonly source: string;
    };

interface OpenInline {
  readonly tag: InlineTag;
  readonly parts: Array<HtmlPart>;
}

export const DETAILS_ISLAND = "Details";

const MARK = "\uFEFF";

const SUMMARY_SIGNAL = "\uFDD1";

const RESERVED = /[\uFEFF\uFDD1]/gu;

const MARKS = /\uFEFF/gu;

const RAW_TAG_OR_MARK_ENTITY =
  /<(?:\/?(?:details|summary|kbd|sub|sup|mark)|details open|br ?\/?)>|&#(?:[xX]0*[fF][eE][fF][fF]|0*65279);/gu;

const TAG_HEAD = /^<\/?[a-z]+/u;

const LINE_LEAD = /^[ \t]*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+)*$/u;

const DETAILS_MARK = /<(?<close>\/?)details\uFEFF(?: open)?>/gu;

const STRUCTURE_MARK =
  /<(?<close>\/?)(?<name>details|summary)\uFEFF(?<shown> open)?>/gu;

const INLINE_MARK =
  /<(?<close>\/?)(?<name>kbd|sub|sup|mark)\uFEFF>|<br\uFEFF ?\/?>/gu;

const MARKED_TAG = /<\/?[a-z]+\uFEFF[^>]*>/gu;

const DEFAULT_SUMMARY = "Details";

const LINE_BREAK: LineBreak = { _tag: "Break" };

const isInlineTag = (value: string): value is InlineTag =>
  InlineTag.some((tag) => tag === value);

const isEscaped = (text: string, at: number): boolean => {
  let slashes = 0;

  while (text.charAt(at - slashes - 1) === "\\") {
    slashes += 1;
  }

  return slashes % 2 === 1;
};

const startsLine = (text: string, at: number): boolean =>
  LINE_LEAD.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at));

const atColumnZero = (text: string, at: number): boolean =>
  at === 0 || text.charAt(at - 1) === "\n";

const followsText = (text: string, at: number): boolean =>
  at > 0 &&
  text.charAt(at - 1) === "\n" &&
  text.slice(text.lastIndexOf("\n", at - 2) + 1, at - 1).trim() !== "";

export const unmarkHtml = (value: string): string =>
  value.includes(MARK) ? value.replaceAll(MARKS, "") : value;

export const htmlProse = (value: string): string =>
  value.includes(MARK) ? value.replaceAll(MARKED_TAG, "") : value;

export const markHtml = (text: string): string => {
  const clean = text.replaceAll(RESERVED, "");

  if (!clean.includes("<") && !clean.includes("&#")) {
    return clean;
  }

  const literal = literalSpans(clean);
  const openedAtColumnZero: Array<boolean> = [];

  return clean.replaceAll(
    RAW_TAG_OR_MARK_ENTITY,
    (found: string, at: number) => {
      if (isEscaped(clean, at) || isInsideRanges(literal, at)) {
        return found;
      }

      if (found.startsWith("&")) {
        return "";
      }

      const opens = found.startsWith("<details");

      if (opens && !startsLine(clean, at)) {
        return found;
      }

      const tag = found.replace(TAG_HEAD, (head) => head + MARK);

      if (opens) {
        openedAtColumnZero.push(atColumnZero(clean, at));
      }

      const closesColumnZero =
        found === "</details>" && (openedAtColumnZero.pop() ?? false);

      return (opens || closesColumnZero) && followsText(clean, at)
        ? `\n${tag}`
        : tag;
    }
  );
};

const depthAfter = (chunk: string, depth: number): number => {
  let next = depth;

  for (const found of chunk.matchAll(DETAILS_MARK)) {
    next = found.groups?.close === "/" ? Math.max(0, next - 1) : next + 1;
  }

  return next;
};

export const detailsChunks = (
  chunks: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const merged: Array<string> = [];
  let held = "";
  let depth = 0;

  for (const chunk of chunks) {
    held += chunk;
    depth = depthAfter(chunk, depth);

    if (depth === 0) {
      merged.push(held);
      held = "";
    }
  }

  return depth > 0 ? [...merged, held] : merged;
};

const tokenOf = (
  close: boolean,
  name: string,
  shown: boolean
): DetailsToken => {
  if (name === "summary") {
    return close ? "summaryClose" : "summaryOpen";
  }

  if (close) {
    return "close";
  }

  return shown ? "openShown" : "open";
};

const textPiece = (value: string): ReadonlyArray<Piece> =>
  value === "" ? [] : [{ _tag: "Inline", inline: { _tag: "Text", value } }];

const piecesOfText = (value: string): ReadonlyArray<Piece> => {
  const pieces: Array<Piece> = [];
  let at = 0;

  for (const found of value.matchAll(STRUCTURE_MARK)) {
    pieces.push(...textPiece(value.slice(at, found.index)), {
      _tag: "Token",
      token: tokenOf(
        found.groups?.close === "/",
        found.groups?.name ?? "",
        found.groups?.shown !== undefined
      ),
      source: unmarkHtml(found[0]),
    });
    at = found.index + found[0].length;
  }

  pieces.push(...textPiece(value.slice(at)));

  return pieces;
};

const cleanInline = (inline: Markdown.Inline): Markdown.Inline =>
  Match.valueTags(inline, {
    Text: (text): Markdown.Inline => text,
    HardBreak: (hardBreak): Markdown.Inline => hardBreak,
    InlineCode: (code): Markdown.Inline => ({
      ...code,
      value: unmarkHtml(code.value),
    }),
    Image: (image): Markdown.Inline => ({
      ...image,
      url: unmarkHtml(image.url),
      alt: unmarkHtml(image.alt),
      title: Option.map(image.title, unmarkHtml),
    }),
    Link: (link): Markdown.Inline => ({
      ...link,
      url: unmarkHtml(link.url),
      title: Option.map(link.title, unmarkHtml),
      content: link.content.map(cleanInline),
    }),
    Emphasis: (inner): Markdown.Inline => ({
      ...inner,
      content: inner.content.map(cleanInline),
    }),
    Strong: (inner): Markdown.Inline => ({
      ...inner,
      content: inner.content.map(cleanInline),
    }),
    Strikethrough: (inner): Markdown.Inline => ({
      ...inner,
      content: inner.content.map(cleanInline),
    }),
  });

const cleanRow = (row: Markdown.TableRow): Markdown.TableRow => ({
  ...row,
  cells: row.cells.map((cell) => ({
    ...cell,
    content: cell.content.map(cleanInline),
  })),
});

const isBlankInline = (inline: Markdown.Inline): boolean =>
  inline._tag === "HardBreak" ||
  (inline._tag === "Text" && inline.value.trim() === "");

const trimmedText = (
  inline: Markdown.Inline,
  first: boolean,
  last: boolean
): Markdown.Inline => {
  if (inline._tag !== "Text") {
    return inline;
  }

  const start = first ? inline.value.trimStart() : inline.value;

  return { _tag: "Text", value: last ? start.trimEnd() : start };
};

const trimRun = (
  run: ReadonlyArray<Markdown.Inline>
): ReadonlyArray<Markdown.Inline> => {
  const start = run.findIndex((inline) => !isBlankInline(inline));
  const end = run.findLastIndex((inline) => !isBlankInline(inline));

  if (start === -1) {
    return [];
  }

  return run
    .slice(start, end + 1)
    .map((inline, index, kept) =>
      trimmedText(inline, index === 0, index === kept.length - 1)
    );
};

const summaryParagraph = (
  summary: ReadonlyArray<Markdown.Inline>
): Markdown.Paragraph => {
  const content = trimRun(summary);

  return {
    _tag: "Paragraph",
    content: [
      { _tag: "Text", value: SUMMARY_SIGNAL },
      ...(content.length === 0
        ? [{ _tag: "Text", value: DEFAULT_SUMMARY } as const]
        : content),
    ],
  };
};

export const isDetailsSummary = (paragraph: Markdown.Paragraph): boolean => {
  const [first] = paragraph.content;

  return first?._tag === "Text" && first.value === SUMMARY_SIGNAL;
};

const newFrame = (shown: boolean): DetailsFrame => ({
  shown,
  blocks: [],
  summary: [],
  phase: "start",
});

const place = (frame: DetailsFrame, block: Markdown.Block): void => {
  frame.blocks.push(block);
  frame.phase = frame.phase === "start" ? "body" : frame.phase;
};

const holdsStructure = (paragraph: Markdown.Paragraph): boolean =>
  paragraph.content.some(
    (inline) =>
      inline._tag === "Text" &&
      inline.value.includes(MARK) &&
      piecesOfText(inline.value).some((piece) => piece._tag === "Token")
  );

const detailsIsland = (frame: DetailsFrame): Markdown.Island => ({
  _tag: "Island",
  name: DETAILS_ISLAND,
  attributes: { open: frame.shown ? "true" : "false" },
  blocks: [summaryParagraph(frame.summary), ...frame.blocks],
});

const groupDetails = (
  blocks: ReadonlyArray<Markdown.Block>
): ReadonlyArray<Markdown.Block> => {
  const root = newFrame(false);
  const stack: Array<DetailsFrame> = [root];
  const top = (): DetailsFrame => stack.at(-1) ?? root;
  const closeTop = (): void => {
    const frame = stack.pop();

    if (frame !== undefined) {
      place(top(), detailsIsland(frame));
    }
  };

  for (const block of blocks) {
    if (block._tag === "Paragraph" && holdsStructure(block)) {
      let run: Array<Markdown.Inline> = [];
      const flush = (): void => {
        const frame = top();

        if (frame.phase === "summary") {
          frame.summary.push(...run);
        } else {
          const content = trimRun(run);

          if (content.length > 0) {
            place(frame, { _tag: "Paragraph", content });
          }
        }

        run = [];
      };
      const literal = (source: string): void => {
        run.push({ _tag: "Text", value: source });
      };

      for (const piece of block.content.flatMap((inline) =>
        inline._tag === "Text"
          ? piecesOfText(inline.value)
          : [{ _tag: "Inline", inline: cleanInline(inline) } as const]
      )) {
        if (piece._tag === "Inline") {
          run.push(piece.inline);
          continue;
        }

        const frame = top();
        const nested = stack.length > 1;

        if (piece.token === "open" || piece.token === "openShown") {
          flush();
          stack.push(newFrame(piece.token === "openShown"));
        } else if (piece.token === "close" && nested) {
          flush();
          closeTop();
        } else if (
          piece.token === "summaryOpen" &&
          nested &&
          frame.phase === "start" &&
          run.every(isBlankInline)
        ) {
          run = [];
          frame.phase = "summary";
        } else if (
          piece.token === "summaryClose" &&
          frame.phase === "summary"
        ) {
          frame.summary.push(...run);
          run = [];
          frame.phase = "body";
        } else {
          literal(piece.source);
        }
      }

      flush();
    } else {
      place(top(), cleanBlock(block));
    }
  }

  while (stack.length > 1) {
    closeTop();
  }

  return root.blocks;
};

const cleanItem = (item: Markdown.ListItem): Markdown.ListItem => ({
  ...item,
  blocks: groupDetails(item.blocks),
});

const cleanBlock = (block: Markdown.Block): Markdown.Block =>
  Match.valueTags(block, {
    Paragraph: (paragraph): Markdown.Block => ({
      ...paragraph,
      content: paragraph.content.map(cleanInline),
    }),
    Heading: (heading): Markdown.Block => ({
      ...heading,
      content: heading.content.map(cleanInline),
    }),
    CodeBlock: (code): Markdown.Block => ({
      ...code,
      value: unmarkHtml(code.value),
    }),
    List: (list): Markdown.Block => ({
      ...list,
      items: [cleanItem(list.items[0]), ...list.items.slice(1).map(cleanItem)],
    }),
    Blockquote: (quote): Markdown.Block => ({
      ...quote,
      blocks: groupDetails(quote.blocks),
    }),
    Island: (island): Markdown.Block => ({
      ...island,
      blocks: groupDetails(island.blocks),
    }),
    Table: (table): Markdown.Block => ({
      ...table,
      headerRow: cleanRow(table.headerRow),
      bodyRows: table.bodyRows.map(cleanRow),
    }),
    ThematicBreak: (thematicBreak): Markdown.Block => thematicBreak,
  });

export const holdsHtml = (text: string): boolean => text.includes(MARK);

export const htmlDocument = (
  document: Markdown.Document
): Markdown.Document => ({ blocks: groupDetails(document.blocks) });

const pushText = (into: Array<HtmlPart>, value: string): void => {
  if (value !== "") {
    into.push(value);
  }
};

export const htmlParts = (value: string): ReadonlyArray<HtmlPart> => {
  if (!value.includes(MARK)) {
    return [value];
  }

  const root: Array<HtmlPart> = [];
  const open: Array<OpenInline> = [];
  const into = (): Array<HtmlPart> => open.at(-1)?.parts ?? root;
  const spill = (): void => {
    const frame = open.pop();

    if (frame !== undefined) {
      into().push(`<${frame.tag}>`, ...frame.parts);
    }
  };
  let at = 0;

  for (const found of value.matchAll(INLINE_MARK)) {
    const name = found.groups?.name ?? "";

    pushText(into(), unmarkHtml(value.slice(at, found.index)));
    at = found.index + found[0].length;

    if (!isInlineTag(name)) {
      into().push(LINE_BREAK);
    } else if (found.groups?.close === "/") {
      const depth = open.findLastIndex((frame) => frame.tag === name);

      if (depth === -1) {
        pushText(into(), `</${name}>`);
      } else {
        while (open.length > depth + 1) {
          spill();
        }

        const frame = open.pop();

        if (frame !== undefined) {
          into().push({ _tag: frame.tag, parts: frame.parts });
        }
      }
    } else {
      open.push({ tag: name, parts: [] });
    }
  }

  pushText(into(), unmarkHtml(value.slice(at)));

  while (open.length > 0) {
    spill();
  }

  return root;
};

const partView = <Msg, R>(
  h: Html.H<Msg>,
  part: HtmlPart,
  text: (value: string) => View.Content<Msg, R> | string
): View.Content<Msg, R> | string => {
  if (Predicate.isString(part)) {
    return text(part);
  }

  const children = (element: InlineElement) =>
    element.parts.map((inner) => partView(h, inner, text));

  return Match.valueTags(part, {
    Break: () => h.br,
    kbd: (element) => h.kbd.children(children(element)),
    sub: (element) => h.sub.children(children(element)),
    sup: (element) => h.sup.children(children(element)),
    mark: (element) => h.mark.children(children(element)),
  });
};

export const htmlTextView = <Msg, R>(
  h: Html.H<Msg>,
  value: string,
  text: (value: string) => View.Content<Msg, R> | string
): View.Content<Msg, R> | string => {
  const parts = htmlParts(value);
  const [only] = parts;

  if (parts.length === 1 && Predicate.isString(only)) {
    return text(only);
  }

  return h.span.children(parts.map((part) => partView(h, part, text)));
};

export const summaryView = <Msg, R>(
  h: Html.H<Msg>,
  content: Markdown.InlineContent<Msg, R>
) =>
  h.summary
    .class(classNames("chat-markdown-details-summary", FOCUS_RING))
    .children(
      Icon(h, "ChevronRight", "small"),
      h.span.children(content.slice(1))
    );

export const detailsView = <Msg, R>(
  h: Html.H<Msg>,
  attributes: Readonly<Record<string, string>>,
  content: ReadonlyArray<View.Content<Msg, R>>
) => {
  const [summary, ...body] = content;

  return h.details
    .attrs({
      "data-slot": "markdown-details",
      open: attributes.open === "true" ? "" : undefined,
    })
    .class("chat-markdown-details")
    .children(
      summary,
      h.div.class("chat-markdown-details-body").children(body)
    );
};
