import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  Effect,
  Function,
  Match,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { Component, Mount } from "effect/ui";
import type { View } from "effect/ui";
import { Markdown, MarkdownParser } from "effect/ui/html";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { FileChipMenuNoDeps } from "./FileChipMenu.ts";
import {
  basenameOf,
  formatPosition,
  inlineCodeCandidate,
  isLabelOf,
  linkDestinationCandidate,
  parentSuffixes,
  resolveInFolder,
  rewriteFileDestination,
  rewriteLinkDestinations,
} from "./FileLinks.ts";
import type {
  FileFolder,
  FilePosition,
  FileTarget,
  ResolvedLink,
} from "./FileLinks.ts";
import { HighlightedCode } from "./HighlightedCode.ts";
import { markdownBlocks, markdownBlockViews } from "./MarkdownBlocks.ts";
import {
  DETAILS_ISLAND,
  detailsChunks,
  detailsView,
  holdsHtml,
  htmlDocument,
  htmlTextView,
  isDetailsSummary,
  markHtml,
  summaryView,
  unmarkHtml,
} from "./MarkdownHtml.ts";
import {
  endsInOpenFence,
  markMath,
  mathParts,
  soleDisplayMath,
  unmarkMath,
} from "./MathParse.ts";
import { mathView } from "./MathView.ts";
import { recentCache } from "./RecentCache.ts";
import type { HighlightLine } from "./SyntaxHighlight.ts";
import { runnableCommand } from "./terminal/TerminalWire.ts";
import {
  isThreadLinkPath,
  rewriteThreadDestination,
  shortThreadId,
  threadLinkOf,
} from "./ThreadLinks.ts";
import type { ThreadLinkTarget } from "./ThreadLinks.ts";

export interface FileLinkActions<Msg> {
  readonly folder: FileFolder;
  readonly onOpen: (target: FileTarget) => Msg;
  readonly onDownload: Option.Option<(target: FileTarget) => Msg>;
}

export interface FileChipCopy<Msg> {
  readonly key: string;
  readonly copied: boolean;
  readonly onCopy: (text: string) => Msg;
}

export interface ThreadLinkActions<Msg> {
  readonly brainId: BrainId;
  readonly resolve: (threadId: ThreadId) => Option.Option<ThreadLinkTarget>;
  readonly onOpen: (threadId: ThreadId) => Msg;
}

export interface FolderImage {
  readonly key: string;
  readonly path: string;
  readonly alt: string;
}

export type FolderImageView<Msg, R> = (
  h: Html.H<Msg>,
  image: FolderImage
) => View.Content<Msg, R>;

export interface MarkdownActions<Msg, R = never> {
  readonly scope: string;
  readonly copied: Option.Option<string>;
  readonly wrapped: ReadonlySet<string>;
  readonly onCopy: (key: string, text: string) => Msg;
  readonly onToggleWrap: (key: string) => Msg;
  readonly onOpenImage: (url: string, alt: string) => Msg;
  readonly files: Option.Option<FileLinkActions<Msg>>;
  readonly elsewhere: Option.Option<MachinePlace>;
  readonly folderImage: Option.Option<FolderImageView<Msg, R>>;
  readonly threads: Option.Option<ThreadLinkActions<Msg>>;
  readonly runInTerminal: Option.Option<(command: string) => Msg>;
}

export const PARSE_CACHE_LIMIT = 2000;

const TEXT_CACHE_LIMIT = 200;

const parseCache = recentCache<Markdown.Document>(PARSE_CACHE_LIMIT);

const blocksCache =
  recentCache<ReadonlyArray<Markdown.Document>>(TEXT_CACHE_LIMIT);

const htmlParseCache = recentCache<Markdown.Document>(TEXT_CACHE_LIMIT);

const replyBlocksCache =
  recentCache<ReadonlyArray<Markdown.Document>>(TEXT_CACHE_LIMIT);

export const AlertKind = [
  "note",
  "tip",
  "important",
  "warning",
  "caution",
] as const;

export type AlertKind = (typeof AlertKind)[number];

const ALERT_MARKER = /^\[!(?<kind>note|tip|important|warning|caution)\]\s*/iu;

const isAlertKind = (value: string): value is AlertKind =>
  AlertKind.some((kind) => kind === value);

const ALERT_ICON: Readonly<Record<AlertKind, IconName>> = {
  note: "Info",
  tip: "Lightbulb",
  important: "MessageCircle",
  warning: "TriangleAlert",
  caution: "OctagonAlert",
};

const ALERT_TITLE: Readonly<Record<AlertKind, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

const stripMarker = (
  content: ReadonlyArray<Markdown.Inline>
): Option.Option<{
  readonly kind: AlertKind;
  readonly rest: ReadonlyArray<Markdown.Inline>;
}> => {
  const [first, ...others] = content;

  if (first?._tag !== "Text") {
    return Option.none();
  }

  const found = ALERT_MARKER.exec(first.value);
  const kind = found?.groups?.kind?.toLowerCase() ?? "";

  if (found === null || !isAlertKind(kind)) {
    return Option.none();
  }

  const remaining = first.value.slice(found[0].length);
  const [next, ...after] = others;
  const rest: ReadonlyArray<Markdown.Inline> =
    remaining === "" && next?._tag === "HardBreak"
      ? after
      : [
          ...(remaining === ""
            ? []
            : [{ _tag: "Text", value: remaining } as const]),
          ...others,
        ];

  return Option.some({ kind, rest });
};

const alertOf = (block: Markdown.Block): Markdown.Block => {
  if (block._tag === "List") {
    return {
      ...block,
      items: [
        { ...block.items[0], blocks: block.items[0].blocks.map(alertOf) },
        ...block.items.slice(1).map((item) => ({
          ...item,
          blocks: item.blocks.map(alertOf),
        })),
      ],
    };
  }

  if (block._tag !== "Blockquote") {
    return block;
  }

  const [lead, ...others] = block.blocks;

  if (lead?._tag !== "Paragraph") {
    return { ...block, blocks: block.blocks.map(alertOf) };
  }

  return Option.match(stripMarker(lead.content), {
    onNone: () => ({ ...block, blocks: block.blocks.map(alertOf) }),
    onSome: ({ kind, rest }): Markdown.Block => ({
      _tag: "Island",
      name: "Alert",
      attributes: { kind },
      blocks: [
        ...(rest.length === 0
          ? []
          : [{ _tag: "Paragraph", content: rest } as const]),
        ...others.map(alertOf),
      ],
    }),
  });
};

const parseUncached = (text: string): Markdown.Document => {
  const prepared = rewriteLinkDestinations(markMath(text), (destination) =>
    Option.orElse(rewriteThreadDestination(destination), () =>
      rewriteFileDestination(destination)
    )
  );
  const parsed = MarkdownParser.parseMarkdownLenient(prepared, {
    islands: {},
  });

  return { blocks: parsed.document.blocks.map(alertOf) };
};

export const parseChatMarkdown = (text: string): Markdown.Document =>
  parseCache.get(text, () => parseUncached(text));

export const parseChatBlocks = (
  text: string
): ReadonlyArray<Markdown.Document> =>
  blocksCache.get(text, () => {
    const blocks = markdownBlocks(text);
    const last = blocks.length - 1;

    return blocks.map((block, index) =>
      index === last ? parseUncached(block) : parseChatMarkdown(block)
    );
  });

const parseReplyChunk = (chunk: string, last: boolean): Markdown.Document => {
  if (!holdsHtml(chunk)) {
    return last ? parseUncached(chunk) : parseChatMarkdown(chunk);
  }

  return last
    ? htmlDocument(parseUncached(chunk))
    : htmlParseCache.get(chunk, () => htmlDocument(parseChatMarkdown(chunk)));
};

export const parseReplyBlocks = (
  text: string
): ReadonlyArray<Markdown.Document> =>
  replyBlocksCache.get(text, () => {
    const chunks = detailsChunks(markdownBlocks(markHtml(text)));
    const last = chunks.length - 1;

    return chunks.map((chunk, index) => parseReplyChunk(chunk, index === last));
  });

export const parseCacheSize = (): number => parseCache.size();

export const inlineText = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((inline) => {
      switch (inline._tag) {
        case "Text": {
          return unmarkHtml(unmarkMath(inline.value));
        }
        case "InlineCode": {
          return inline.value;
        }
        case "HardBreak": {
          return "\n";
        }
        case "Image": {
          return inline.alt;
        }
        case "Emphasis":
        case "Strong":
        case "Strikethrough":
        case "Link": {
          return inlineText(inline.content);
        }
        default: {
          return "";
        }
      }
    })
    .join("");

const escapeCell = (text: string): string =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

const markdownRow = (cells: ReadonlyArray<Markdown.TableCell>): string =>
  `| ${cells.map((cell) => escapeCell(inlineText(cell.content))).join(" | ")} |`;

export const tableMarkdown = (table: Markdown.Table): string =>
  [
    markdownRow(table.headerRow.cells),
    `| ${table.headerRow.cells.map(() => "---").join(" | ")} |`,
    ...table.bodyRows.map((body) => markdownRow(body.cells)),
  ].join("\n");

const csvCell = (text: string): string =>
  /[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

export const tableCsv = (table: Markdown.Table): string =>
  [table.headerRow, ...table.bodyRows]
    .map((row) =>
      row.cells.map((cell) => csvCell(inlineText(cell.content))).join(",")
    )
    .join("\n");

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const HTML_ALIGN: Readonly<Record<Markdown.Alignment, string>> = {
  None: "",
  Left: ' style="text-align:left"',
  Center: ' style="text-align:center"',
  Right: ' style="text-align:right"',
};

const htmlRow = (
  row: Markdown.TableRow,
  tag: "th" | "td",
  alignments: ReadonlyArray<Markdown.Alignment>
): string =>
  `    <tr>${row.cells
    .map(
      (cell, column) =>
        `<${tag}${HTML_ALIGN[alignments[column] ?? "None"]}>${escapeHtml(
          inlineText(cell.content)
        ).replaceAll("\n", "<br>")}</${tag}>`
    )
    .join("")}</tr>`;

export const tableHtml = (table: Markdown.Table): string =>
  [
    "<table>",
    "  <thead>",
    htmlRow(table.headerRow, "th", table.alignments),
    "  </thead>",
    ...(table.bodyRows.length === 0
      ? []
      : [
          "  <tbody>",
          ...table.bodyRows.map((row) => htmlRow(row, "td", table.alignments)),
          "  </tbody>",
        ]),
    "</table>",
  ].join("\n");

const TSV_BREAK = /[\t\n]+/gu;

export const tableTsv = (table: Markdown.Table): string =>
  [table.headerRow, ...table.bodyRows]
    .map((row) =>
      row.cells
        .map((cell) => inlineText(cell.content).replaceAll(TSV_BREAK, " "))
        .join("\t")
    )
    .join("\n");

const FILE_REFERENCE =
  /^[\w@.~-]*\/?[\w./@~-]+\.[A-Za-z0-9]+(?::\d+(?::\d+)?)?$/u;

export const isFileReference = (value: string): boolean =>
  value.length < 240 && value.includes(".") && FILE_REFERENCE.test(value);

export const highlightedLines = <Msg>(
  h: Html.H<Msg>,
  lines: ReadonlyArray<HighlightLine>
) =>
  lines.map((line, index) =>
    h.span
      .key(String(index))
      .class("code-line")
      .children(
        line.length === 0
          ? "\n"
          : [
              ...line.map((token) =>
                token.kind === "plain"
                  ? token.text
                  : h.span.class(`syn-${token.kind}`).children(token.text)
              ),
              "\n",
            ]
      )
  );

export const toolbarButton = <Msg>(
  h: Html.H<Msg>,
  label: string,
  icon: IconName,
  message: Msg,
  pressed: Option.Option<boolean>,
  text: Option.Option<string>
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": label,
      title: label,
      "aria-pressed": Option.getOrUndefined(
        Option.map(pressed, (value) => (value ? "true" : "false"))
      ),
    })
    .class(
      classNames(
        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-3 hover:bg-select-2 hover:text-ink-1 aria-pressed:bg-select-3 aria-pressed:text-ink-1",
        TYPE.micro,
        FOCUS_RING
      )
    )
    .on("click", message)
    .children(Icon(h, icon, "small"), Option.getOrUndefined(text));

const metaLabel = (meta: Option.Option<string>): Option.Option<string> =>
  Option.flatMap(meta, (value) => {
    const titled = /(?:title|file|filename)=["']?(?<name>[^"'\s]+)/u.exec(
      value
    );

    if (titled?.groups?.name !== undefined) {
      return Option.some(titled.groups.name);
    }

    const word = value.trim().split(/\s+/u)[0] ?? "";

    return word.includes(".") || word.includes("/")
      ? Option.some(word)
      : Option.none();
  });

export const codeBlockView = <Msg, R>(
  h: Html.H<Msg>,
  block: Markdown.CodeBlock,
  key: string,
  actions: MarkdownActions<Msg, R>,
  streaming: boolean
) => {
  const language = Option.getOrElse(block.language, () => "text");
  const label = Option.getOrElse(metaLabel(block.meta), () => language);
  const wrapped = actions.wrapped.has(key);
  const copied = Option.contains(actions.copied, key);
  const run = Option.flatMap(actions.runInTerminal, (onRun) =>
    Option.map(runnableCommand(block.language, block.value, streaming), onRun)
  );

  return h.div
    .attrs({
      "data-slot": "code-block",
      dir: "ltr",
      "data-language": language,
      "data-wrapped": wrapped ? "true" : "false",
    })
    .class("chat-markdown-codeblock")
    .children(
      h.div
        .class("chat-markdown-codeblock-header")
        .children(
          h.span
            .class("min-w-0 truncate font-(family-name:--font-code)")
            .children(label),
          h.span
            .class("ms-auto flex items-center gap-0.5")
            .children(
              toolbarButton(
                h,
                wrapped ? "Stop wrapping lines" : "Wrap lines",
                "WrapText",
                actions.onToggleWrap(key),
                Option.some(wrapped),
                Option.none()
              ),
              Option.isSome(run) &&
                toolbarButton(
                  h,
                  "Run in terminal",
                  "Play",
                  run.value,
                  Option.none(),
                  Option.none()
                ),
              toolbarButton(
                h,
                copied ? "Copied" : "Copy code",
                copied ? "Check" : "Copy",
                actions.onCopy(key, block.value),
                Option.none(),
                Option.some(copied ? "Copied" : "Copy")
              )
            )
        ),
      h.pre.children(
        HighlightedCode(h, {
          key: `${key}:${language}`,
          props: { text: block.value, fence: language, streaming },
          view: ({ lines }) => h.code.children(highlightedLines(h, lines)),
        })
      )
    );
};

const tableView = <Msg, R>(
  h: Html.H<Msg>,
  table: Markdown.Table,
  headerRow: View.Content<Msg, R>,
  bodyRows: ReadonlyArray<View.Content<Msg, R>>,
  key: string,
  actions: MarkdownActions<Msg, R>
) => {
  const copied = Option.contains(actions.copied, key);
  const csvKey = `${key}:csv`;
  const copiedCsv = Option.contains(actions.copied, csvKey);
  const htmlKey = `${key}:html`;
  const copiedHtml = Option.contains(actions.copied, htmlKey);
  const chatKey = `${key}:chat`;
  const copiedChat = Option.contains(actions.copied, chatKey);

  return h.div
    .attr("data-slot", "markdown-table")
    .class("chat-markdown-table")
    .children(
      h.div
        .class("chat-markdown-table-scroll")
        .children(
          h.table.children(
            h.thead.children(headerRow),
            h.tbody.children(bodyRows)
          )
        ),
      h.div
        .class("chat-markdown-table-actions")
        .children(
          toolbarButton(
            h,
            copied ? "Copied" : "Copy table as Markdown",
            copied ? "Check" : "Copy",
            actions.onCopy(key, tableMarkdown(table)),
            Option.none(),
            Option.some(copied ? "Copied" : "Markdown")
          ),
          toolbarButton(
            h,
            copiedCsv ? "Copied" : "Copy table as CSV",
            copiedCsv ? "Check" : "Table",
            actions.onCopy(csvKey, tableCsv(table)),
            Option.none(),
            Option.some(copiedCsv ? "Copied" : "CSV")
          ),
          toolbarButton(
            h,
            copiedHtml ? "Copied" : "Copy table as HTML",
            copiedHtml ? "Check" : "Globe",
            actions.onCopy(htmlKey, tableHtml(table)),
            Option.none(),
            Option.some(copiedHtml ? "Copied" : "HTML")
          ),
          toolbarButton(
            h,
            copiedChat ? "Copied" : "Copy table for chat apps, tab-separated",
            copiedChat ? "Check" : "MessageCircle",
            actions.onCopy(chatKey, tableTsv(table)),
            Option.none(),
            Option.some(copiedChat ? "Copied" : "Chat")
          )
        )
    );
};

const alertView = <Msg, R>(
  h: Html.H<Msg>,
  attributes: Readonly<Record<string, string>>,
  content: ReadonlyArray<View.Content<Msg, R>>
) => {
  const kind = attributes.kind ?? "note";
  const shown: AlertKind = isAlertKind(kind) ? kind : "note";

  return h.div
    .attrs({ "data-slot": "markdown-alert", "data-alert": shown, role: "note" })
    .class("chat-markdown-alert")
    .children(
      h.p
        .class("chat-markdown-alert-title")
        .children(Icon(h, ALERT_ICON[shown], "small"), ALERT_TITLE[shown]),
      content
    );
};

const REMOTE_HOST = /^https?:\/\/(?<host>[^/?#]+)/iu;

export const remoteImageHost = (url: string): Option.Option<string> =>
  Option.fromNullishOr(REMOTE_HOST.exec(url)?.groups?.host);

const INLINE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/u;

export const isInlineImage = (url: string): boolean => INLINE_IMAGE.test(url);

const imageView = <Msg, R>(
  h: Html.H<Msg>,
  image: { readonly url: string; readonly alt: string },
  actions: MarkdownActions<Msg, R>
) => {
  if (isInlineImage(image.url)) {
    return h.button
      .attrs({
        type: "button",
        "aria-label":
          image.alt === "" ? "Open image" : `Open image: ${image.alt}`,
      })
      .class("chat-markdown-image")
      .on("click", actions.onOpenImage(image.url, image.alt))
      .children(
        h.img.attrs({
          src: image.url,
          alt: image.alt,
          loading: "lazy",
          decoding: "async",
        })
      );
  }

  return Option.match(
    Markdown.isAllowedUrl(image.url)
      ? remoteImageHost(image.url)
      : Option.none(),
    {
      onNone: () => h.span.children(image.alt),
      onSome: (host) =>
        h.a
          .attrs({
            href: image.url,
            target: "_blank",
            rel: "noopener noreferrer",
            referrerpolicy: "no-referrer",
            "data-slot": "remote-image",
            title: `Image from ${host}, not loaded`,
          })
          .class("chat-markdown-remote-image")
          .children(
            Icon(h, "Image", "small"),
            h.span.children(image.alt === "" ? "Image" : image.alt),
            h.span.class("chat-markdown-remote-host").children(host)
          ),
    }
  );
};

export const folderImagePath = (
  url: string,
  folder: FileFolder
): Option.Option<string> =>
  Option.flatMap(linkDestinationCandidate(url), (position) =>
    Option.flatMap(resolveInFolder(position, folder), (resolved) =>
      resolved.isFolder ? Option.none() : Option.some(resolved.target.path)
    )
  );

const NO_CANDIDATES: ReadonlyArray<FilePosition> = [];

const candidatesIn = (
  content: ReadonlyArray<Markdown.Inline>
): ReadonlyArray<FilePosition> =>
  content.flatMap((inline) =>
    Match.valueTags(inline, {
      InlineCode: ({ value }) => Option.toArray(inlineCodeCandidate(value)),
      Link: (link): ReadonlyArray<FilePosition> => [
        ...Option.toArray(linkDestinationCandidate(link.url)),
        ...candidatesIn(link.content),
      ],
      Emphasis: (inner) => candidatesIn(inner.content),
      Strong: (inner) => candidatesIn(inner.content),
      Strikethrough: (inner) => candidatesIn(inner.content),
      Text: () => NO_CANDIDATES,
      HardBreak: () => NO_CANDIDATES,
      Image: () => NO_CANDIDATES,
    })
  );

const candidatesOf = (block: Markdown.Block): ReadonlyArray<FilePosition> =>
  Match.valueTags(block, {
    Paragraph: ({ content }) => candidatesIn(content),
    Heading: ({ content }) => candidatesIn(content),
    Blockquote: ({ blocks }) => blocks.flatMap(candidatesOf),
    Island: ({ blocks }) => blocks.flatMap(candidatesOf),
    List: ({ items }) =>
      items.flatMap((item) => item.blocks.flatMap(candidatesOf)),
    Table: ({ bodyRows, headerRow }) =>
      [headerRow, ...bodyRows].flatMap((row) =>
        row.cells.flatMap((cell) => candidatesIn(cell.content))
      ),
    CodeBlock: () => NO_CANDIDATES,
    ThematicBreak: () => NO_CANDIDATES,
  });

const suffixCache = recentCache<ReadonlyMap<string, string>>(TEXT_CACHE_LIMIT);

export const fileSuffixesOf = (
  text: string,
  documents: ReadonlyArray<Markdown.Document>,
  folder: FileFolder
): ReadonlyMap<string, string> =>
  suffixCache.get(`${folder.root}\0${folder.baseDir}\0${text}`, () =>
    parentSuffixes([
      ...new Set(
        documents
          .flatMap((document) => document.blocks)
          .flatMap(candidatesOf)
          .flatMap((position) =>
            Option.toArray(resolveInFolder(position, folder))
          )
          .filter((resolved) => resolved.target.path !== "")
          .map((resolved) => resolved.target.path)
      ),
    ])
  );

export const fileChip = <Msg>(
  h: Html.H<Msg>,
  copy: FileChipCopy<Msg>,
  resolved: ResolvedLink,
  files: FileLinkActions<Msg>,
  suffixes: ReadonlyMap<string, string>
) => {
  const { target } = resolved;
  const name = basenameOf(target.path, files.folder.root);
  const suffix = Option.fromUndefinedOr(suffixes.get(target.path));
  const shown = formatPosition({
    ...target,
    path: target.path === "" ? name : target.path,
  });

  return h.span
    .attr("data-slot", "file-chip-group")
    .class(
      "inline-flex max-w-full items-stretch gap-px align-bottom [.file-link-labeled>&]:ms-1 [&_.file-chip]:min-w-0"
    )
    .children(
      FileChipMenuNoDeps(h, {
        key: copy.key,
        props: {
          root: files.folder.root,
          target,
          isFolder: resolved.isFolder,
          canDownload: Option.isSome(files.onDownload),
          shown,
          parent: suffix,
          copied: copy.copied,
        },
        onEmit: {
          Opened: ({ target: picked }) => files.onOpen(picked),
          Copied: ({ text }) => copy.onCopy(text),
          Downloaded: ({ target: picked }) =>
            Option.match(files.onDownload, {
              onNone: Function.constUndefined,
              onSome: (onDownload) => onDownload(picked),
            }),
        },
      })
    );
};

export const remoteFileWhy = ({ title }: MachinePlace): string =>
  `On ${title}. It can't be opened from here yet.`;

const remoteFile = <Msg>(h: Html.H<Msg>, path: string, place: MachinePlace) =>
  h.span
    .attrs({
      "data-slot": "remote-file",
      dir: "ltr",
      title: `${path}\n${remoteFileWhy(place)}`,
    })
    .class("remote-file")
    .children(
      Icon(h, "Desktop", "small"),
      h.span.class("min-w-0 [overflow-wrap:anywhere]").children(path),
      h.span.class("sr-only").children(` (${remoteFileWhy(place)})`)
    );

const ANCHOR_DROPPED = /[^\p{L}\p{N}\s_-]/gu;

const ANCHOR_SPACE = /\s+/gu;

export const headingAnchor = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replaceAll(ANCHOR_DROPPED, "")
    .replaceAll(ANCHOR_SPACE, "-");

const fragmentOf = (href: string): Option.Option<string> =>
  href.startsWith("#") && href.length > 1
    ? Option.some(
        Option.getOrElse(
          Option.liftThrowable(() => decodeURIComponent(href.slice(1)))(),
          () => href.slice(1)
        )
      )
    : Option.none();

const fragmentTarget = (
  from: HTMLElement,
  fragment: string
): Option.Option<Element> => {
  const selector = `[data-anchor="${CSS.escape(headingAnchor(fragment))}"]`;

  return Option.orElse(
    Option.fromNullishOr(
      from.closest(".chat-markdown")?.querySelector(selector)
    ),
    () =>
      Option.orElse(
        Option.fromNullishOr(document.querySelector(selector)),
        () =>
          Option.fromNullishOr(
            document.querySelector(`#${CSS.escape(fragment)}`)
          )
      )
  );
};

export const ScrollToFragment = Mount.make(
  "ScrollToFragment",
  { args: { fragment: Schema.String } },
  (node: HTMLAnchorElement, args, changes) =>
    Effect.scoped(
      Effect.gen(function* () {
        const shown = { fragment: args.fragment };
        const scroll = (event: MouseEvent) => {
          event.preventDefault();

          Option.map(fragmentTarget(node, shown.fragment), (target) => {
            target.scrollIntoView({
              behavior: globalThis.matchMedia(
                "(prefers-reduced-motion: reduce)"
              ).matches
                ? "auto"
                : "smooth",
              block: "start",
            });
          });
        };

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener("click", scroll);
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener("click", scroll);
            })
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            shown.fragment = next.fragment;
          })
        );

        return Component.noop;
      })
    )
);

export const threadChip = <Msg>(
  h: Html.H<Msg>,
  threadId: ThreadId,
  threads: ThreadLinkActions<Msg>
) => {
  const target = threads.resolve(threadId);
  const title = Option.getOrElse(
    Option.flatMap(target, (known) => known.title),
    () => shortThreadId(threadId)
  );
  const tooltip = Option.match(target, {
    onNone: () => "Thread not found",
    onSome: (known) => Option.getOrElse(known.projectTitle, () => title),
  });

  return h.button
    .attrs({
      type: "button",
      title: tooltip,
      "aria-label": `Open thread ${title}`,
      "data-slot": "thread-link",
      "data-known": Option.isSome(target) ? "true" : "false",
    })
    .class(classNames("thread-chip", FOCUS_RING))
    .on("click", threads.onOpen(threadId))
    .children(
      Icon(
        h,
        Option.isSome(target) ? "MessageCircle" : "MessageSquareDashed",
        "small"
      ),
      h.span.class("thread-chip-title").children(title)
    );
};

const headingView = <Msg, R>(
  h: Html.H<Msg>,
  level: Markdown.HeadingLevel,
  anchor: string,
  content: Markdown.InlineContent<Msg, R>
) => {
  if (level === 1) {
    return h.h1.attr("data-anchor", anchor).children(content);
  }

  if (level === 2) {
    return h.h2.attr("data-anchor", anchor).children(content);
  }

  if (level === 3) {
    return h.h3.attr("data-anchor", anchor).children(content);
  }

  if (level === 4) {
    return h.h4.attr("data-anchor", anchor).children(content);
  }

  return level === 5
    ? h.h5.attr("data-anchor", anchor).children(content)
    : h.h6.attr("data-anchor", anchor).children(content);
};

const codeBlockCount = (blocks: ReadonlyArray<Markdown.Block>): number =>
  blocks.reduce(
    (count, block) =>
      count +
      Match.valueTags(block, {
        CodeBlock: () => 1,
        Blockquote: (inner) => codeBlockCount(inner.blocks),
        Island: (inner) => codeBlockCount(inner.blocks),
        List: ({ items }) =>
          items.reduce((sum, item) => sum + codeBlockCount(item.blocks), 0),
        Paragraph: () => 0,
        Heading: () => 0,
        Table: () => 0,
        ThematicBreak: () => 0,
      }),
    0
  );

const textView = <Msg>(h: Html.H<Msg>, value: string) => {
  const parts = mathParts(value);
  const [only] = parts;

  if (parts.length === 1 && Predicate.isString(only)) {
    return only;
  }

  return h.span.children(
    parts.map((part) =>
      Predicate.isString(part) ? part : mathView(h, part, false)
    )
  );
};

const markdownView = <Msg, R>(
  h: Html.H<Msg>,
  text: string,
  actions: MarkdownActions<Msg, R>,
  streaming: boolean,
  html: boolean
) => {
  const documents = html ? parseReplyBlocks(text) : parseChatBlocks(text);
  const { elsewhere, files, folderImage, threads } = actions;
  const openFence =
    streaming && endsInOpenFence(text)
      ? codeBlockCount(documents.flatMap((document) => document.blocks)) - 1
      : -1;
  const suffixes = Option.match(files, {
    onNone: (): ReadonlyMap<string, string> => new Map(),
    onSome: (shown) => fileSuffixesOf(text, documents, shown.folder),
  });
  let tables = 0;
  let images = 0;
  let codeBlocks = 0;
  let fileChips = 0;
  const nextChipCopy = (): FileChipCopy<Msg> => {
    const key = `${actions.scope}:file:${String(fileChips)}`;

    fileChips += 1;

    return {
      key,
      copied: Option.contains(actions.copied, key),
      onCopy: (path) => actions.onCopy(key, path),
    };
  };
  const config: Markdown.ViewConfig<Msg, R> = {
    views: {
      CodeBlock: (inner, block, occurrence) => {
        const tex = block.value.trim();
        const index = codeBlocks + occurrence;

        return Option.contains(block.language, "math") &&
          tex !== "" &&
          index !== openFence
          ? mathView(inner, { source: block.value, tex, display: true }, true)
          : codeBlockView(
              inner,
              block,
              `${actions.scope}:code:${String(index)}`,
              actions,
              index === openFence
            );
      },
      Text: (inner, node) =>
        html
          ? htmlTextView(inner, node.value, (value) => textView(inner, value))
          : textView(inner, node.value),
      Paragraph: (inner, paragraph, content) => {
        if (html && isDetailsSummary(paragraph)) {
          return summaryView(inner, content);
        }

        const [only] = paragraph.content;
        const sole =
          paragraph.content.length === 1 && only?._tag === "Text"
            ? soleDisplayMath(only.value)
            : Option.none();

        return Option.isSome(sole)
          ? mathView(inner, sole.value, true)
          : inner.p.children(content);
      },
      Heading: (inner, heading, content) =>
        headingView(
          inner,
          heading.level,
          headingAnchor(inlineText(heading.content)),
          content
        ),
      Table: (inner, table, headerRow, bodyRows) => {
        const key = `${actions.scope}:table:${String(tables)}`;

        tables += 1;

        return tableView(inner, table, headerRow, bodyRows, key, actions);
      },
      Link: (inner, link, content) => {
        const thread = Option.flatMap(threads, (shown) =>
          threadLinkOf(link.url, shown.brainId)
        );

        if (Option.isSome(thread) && Option.isSome(threads)) {
          return threadChip(inner, thread.value, threads.value);
        }

        if (isThreadLinkPath(link.url)) {
          return inner.span.children(content);
        }

        const fragment = fragmentOf(link.url);

        if (Option.isSome(fragment)) {
          return inner.a
            .attrs({ href: link.url, "data-slot": "fragment-link" })
            .onMount(ScrollToFragment({ fragment: fragment.value }))
            .children(content);
        }

        const pointed = linkDestinationCandidate(link.url);

        if (Option.isSome(pointed) && Option.isSome(elsewhere)) {
          const label = inlineText(link.content);
          const path = formatPosition(pointed.value);

          return path.endsWith(label)
            ? remoteFile(inner, path, elsewhere.value)
            : inner.span.children(
                content,
                " ",
                remoteFile(inner, path, elsewhere.value)
              );
        }

        const candidate = Option.flatMap(files, () => pointed);

        if (Option.isSome(candidate) && Option.isSome(files)) {
          return Option.match(
            resolveInFolder(candidate.value, files.value.folder),
            {
              onNone: () => inner.span.children(content),
              onSome: (resolved) =>
                isLabelOf(inlineText(link.content), resolved.target)
                  ? fileChip(
                      inner,
                      nextChipCopy(),
                      resolved,
                      files.value,
                      suffixes
                    )
                  : inner.span
                      .class("file-link-labeled")
                      .children(
                        content,
                        fileChip(
                          inner,
                          nextChipCopy(),
                          resolved,
                          files.value,
                          suffixes
                        )
                      ),
            }
          );
        }

        return inner.a
          .attrs({
            href: link.url,
            title: link.url,
            target: "_blank",
            rel: "noopener noreferrer",
          })
          .children(content);
      },
      Image: (inner, image) => {
        const path = Option.flatMap(files, (shown) =>
          folderImagePath(image.url, shown.folder)
        );

        if (Option.isNone(path) || Option.isNone(folderImage)) {
          return imageView(inner, image, actions);
        }

        const key = `${actions.scope}:image:${String(images)}`;

        images += 1;

        return folderImage.value(inner, {
          key,
          path: path.value,
          alt: image.alt,
        });
      },
      InlineCode: (inner, code) => {
        const resolved = Option.flatMap(files, (shown) =>
          Option.flatMap(inlineCodeCandidate(code.value), (position) =>
            resolveInFolder(position, shown.folder)
          )
        );

        if (Option.isSome(resolved) && Option.isSome(files)) {
          return fileChip(
            inner,
            nextChipCopy(),
            resolved.value,
            files.value,
            suffixes
          );
        }

        return isFileReference(code.value)
          ? inner.code
              .attrs({ dir: "ltr", "data-file-reference": "true" })
              .children(code.value)
          : inner.code.attr("dir", "ltr").children(code.value);
      },
      ListItem: (inner, item, blocks) =>
        Option.isSome(item.checked)
          ? inner.li
              .attr("data-task", item.checked.value ? "done" : "open")
              .children(
                inner.input
                  .attrs({
                    type: "checkbox",
                    "aria-label": item.checked.value ? "Done" : "Not done",
                  })
                  .disabled(true)
                  .checked(item.checked.value),
                blocks
              )
          : inner.li.children(blocks),
    },
    islands: {
      Alert: (inner, attributes, content) =>
        alertView(inner, attributes, content),
      [DETAILS_ISLAND]: (inner, attributes, content) =>
        detailsView(inner, attributes, content),
    },
  };

  return h.div
    .class("chat-markdown")
    .attr("data-streaming", streaming ? "true" : undefined)
    .children(
      markdownBlockViews(h, documents, streaming, (document) => {
        const rendered = Markdown.viewBlocks(h, document, config);

        codeBlocks += codeBlockCount(document.blocks);

        return rendered;
      })
    );
};

export const chatMarkdown = <Msg, R = never>(
  h: Html.H<Msg>,
  text: string,
  actions: MarkdownActions<Msg, R>,
  streaming: boolean
) => markdownView(h, text, actions, streaming, true);

export const sentMessageMarkdown = <Msg, R = never>(
  h: Html.H<Msg>,
  text: string,
  actions: MarkdownActions<Msg, R>,
  streaming: boolean
) => markdownView(h, text, actions, streaming, false);
