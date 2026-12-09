import { Option } from "effect";
import type { View } from "effect/ui";
import { Markdown, MarkdownParser } from "effect/ui/html";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { recentCache } from "./RecentCache.ts";
import { highlight, languageOf } from "./SyntaxHighlight.ts";
import type { HighlightLine } from "./SyntaxHighlight.ts";

export interface MarkdownActions<Msg> {
  readonly scope: string;
  readonly copied: Option.Option<string>;
  readonly wrapped: ReadonlySet<string>;
  readonly onCopy: (key: string, text: string) => Msg;
  readonly onToggleWrap: (key: string) => Msg;
  readonly onOpenImage: (url: string, alt: string) => Msg;
}

export const PARSE_CACHE_LIMIT = 200;

const parseCache = recentCache<Markdown.Document>(PARSE_CACHE_LIMIT);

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

export const parseChatMarkdown = (text: string): Markdown.Document =>
  parseCache.get(text, () => {
    const parsed = MarkdownParser.parseMarkdownLenient(text, { islands: {} });

    return { blocks: parsed.document.blocks.map(alertOf) };
  });

export const parseCacheSize = (): number => parseCache.size();

export const inlineText = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((inline) => {
      switch (inline._tag) {
        case "Text":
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

const toolbarButton = <Msg>(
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

export const codeBlockView = <Msg>(
  h: Html.H<Msg>,
  block: Markdown.CodeBlock,
  key: string,
  actions: MarkdownActions<Msg>
) => {
  const language = Option.getOrElse(block.language, () => "text");
  const label = Option.getOrElse(metaLabel(block.meta), () => language);
  const wrapped = actions.wrapped.has(key);
  const copied = Option.contains(actions.copied, key);

  return h.div
    .attrs({
      "data-slot": "code-block",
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
        h.code.children(
          highlightedLines(h, highlight(block.value, languageOf(language)))
        )
      )
    );
};

const tableView = <Msg>(
  h: Html.H<Msg>,
  table: Markdown.Table,
  headerRow: View.Content<Msg>,
  bodyRows: ReadonlyArray<View.Content<Msg>>,
  key: string,
  actions: MarkdownActions<Msg>
) => {
  const copied = Option.contains(actions.copied, key);
  const csvKey = `${key}:csv`;
  const copiedCsv = Option.contains(actions.copied, csvKey);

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
          )
        )
    );
};

const alertView = <Msg>(
  h: Html.H<Msg>,
  attributes: Readonly<Record<string, string>>,
  content: ReadonlyArray<View.Content<Msg>>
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

const imageView = <Msg>(
  h: Html.H<Msg>,
  image: { readonly url: string; readonly alt: string },
  actions: MarkdownActions<Msg>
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

export const chatMarkdown = <Msg>(
  h: Html.H<Msg>,
  text: string,
  actions: MarkdownActions<Msg>,
  streaming: boolean
) => {
  const document = parseChatMarkdown(text);
  let tables = 0;

  return Markdown.view(h, document, {
    views: {
      CodeBlock: (inner, block, index) =>
        codeBlockView(
          inner,
          block,
          `${actions.scope}:code:${String(index)}`,
          actions
        ),
      Table: (inner, table, headerRow, bodyRows) => {
        const key = `${actions.scope}:table:${String(tables)}`;

        tables += 1;

        return tableView(inner, table, headerRow, bodyRows, key, actions);
      },
      Link: (inner, link, content) =>
        inner.a
          .attrs({
            href: link.url,
            title: Option.getOrUndefined(link.title),
            target: "_blank",
            rel: "noopener noreferrer",
          })
          .children(content),
      Image: (inner, image) => imageView(inner, image, actions),
      InlineCode: (inner, code) =>
        isFileReference(code.value)
          ? inner.code.attr("data-file-reference", "true").children(code.value)
          : inner.code.children(code.value),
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
    },
  })
    .class("chat-markdown")
    .attr("data-streaming", streaming ? "true" : undefined);
};
