import { Effect, Option, Stream } from "effect";

import { PROBE } from "../../timeline/list/Place.ts";

export const COPY_SKIP = "data-copy-skip";

const CHIP_SELECTOR =
  'button[data-slot="file-link"], button[data-slot="thread-link"]';

const SKIPPED_SELECTOR = [
  `[${COPY_SKIP}]`,
  `[data-${PROBE}]`,
  "button",
  "input",
  "textarea",
  "select",
  "svg",
  "[popover]",
  '[aria-hidden="true"]',
  ".sr-only",
  ".chat-markdown-codeblock-header",
  ".chat-markdown-table-actions",
  ".chat-markdown-alert-title",
  ".chat-markdown-math-typeset",
].join(", ");

const BLOCK_TAGS: ReadonlySet<string> = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DETAILS",
  "DIV",
  "DL",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TFOOT",
  "THEAD",
  "TR",
  "UL",
]);

interface Context {
  readonly language: string;
}

const NO_CONTEXT: Context = { language: "" };

const isElement = (node: Node): node is Element =>
  node.nodeType === Node.ELEMENT_NODE;

const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;

const dataOf = (element: Element, name: string): Option.Option<string> =>
  element instanceof HTMLElement
    ? Option.fromUndefinedOr(element.dataset[name])
    : Option.none();

const attributeOf = (element: Element, name: string): string =>
  element.getAttribute(name) ?? "";

const isChip = (element: Element): boolean => element.matches(CHIP_SELECTOR);

export const isCopySkipped = (element: Element): boolean =>
  !isChip(element) && element.matches(SKIPPED_SELECTOR);

const isMath = (element: Element): boolean =>
  Option.contains(dataOf(element, "slot"), "markdown-math");

const isDisplayMath = (element: Element): boolean =>
  isMath(element) &&
  Option.contains(dataOf(element, "markdownMath"), "display");

const isBlock = (node: Node): boolean =>
  isElement(node) &&
  !isCopySkipped(node) &&
  (BLOCK_TAGS.has(node.tagName) || isDisplayMath(node));

export const visibleTextNodesOf = (node: Node): ReadonlyArray<Text> => {
  if (isText(node)) {
    return [node];
  }

  if (isElement(node) && isCopySkipped(node)) {
    return [];
  }

  return [...node.childNodes].flatMap(visibleTextNodesOf);
};

export const visibleTextOf = (node: Node): string =>
  visibleTextNodesOf(node)
    .map((text) => text.data)
    .join("");

const longestRun = (text: string, mark: string): number =>
  Math.max(
    0,
    ...[...text.matchAll(new RegExp(`${mark}+`, "gu"))].map(
      (run) => run[0].length
    )
  );

const inlineCode = (text: string): string => {
  const ticks = "`".repeat(longestRun(text, "`") + 1);
  const padded = text.startsWith("`") || text.endsWith("`");

  return padded ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
};

const fenced = (code: string, language: string): string => {
  const body = code.endsWith("\n") ? code.slice(0, -1) : code;
  const fence = "`".repeat(Math.max(3, longestRun(body, "`") + 1));

  return `${fence}${language}\n${body}\n${fence}`;
};

const mathSourceOf = (element: Element): string => {
  const source = element.querySelector(".chat-markdown-math-source");
  const text = source === null ? visibleTextOf(element) : source.textContent;

  return isDisplayMath(element) && !text.trimStart().startsWith("$")
    ? `$$\n${text.trim()}\n$$`
    : text;
};

const wrapped = (mark: string, text: string): string =>
  text.trim() === "" ? text : `${mark}${text}${mark}`;

const inlineChildren = (node: Node, context: Context): string =>
  [...node.childNodes].map((child) => inlineOf(child, context)).join("");

const linkOf = (element: Element, context: Context): string => {
  const href = attributeOf(element, "href");
  const text = inlineChildren(element, context);

  if (href === "") {
    return text;
  }

  return text.trim() === "" ? `<${href}>` : `[${text}](${href})`;
};

const chipOf = (element: Element): string =>
  Option.contains(dataOf(element, "slot"), "file-link")
    ? inlineCode(element.getAttribute("title") ?? visibleTextOf(element))
    : (element.querySelector(".thread-chip-title")?.textContent ??
      element.textContent);

const INLINE_MARK: Readonly<Record<string, string>> = {
  STRONG: "**",
  B: "**",
  EM: "*",
  I: "*",
  DEL: "~~",
  S: "~~",
};

const inlineTag = (element: Element, context: Context): string => {
  const mark = INLINE_MARK[element.tagName];

  if (mark !== undefined) {
    return wrapped(mark, inlineChildren(element, context));
  }

  if (element.tagName === "BR") {
    return "\n";
  }

  if (element.tagName === "CODE") {
    return inlineCode(visibleTextOf(element));
  }

  if (element.tagName === "A") {
    return linkOf(element, context);
  }

  return element.tagName === "IMG"
    ? `![${attributeOf(element, "alt")}](${attributeOf(element, "src")})`
    : inlineChildren(element, context);
};

const inlineElement = (element: Element, context: Context): string => {
  if (isChip(element)) {
    return chipOf(element);
  }

  if (isCopySkipped(element)) {
    return "";
  }

  return isMath(element) ? mathSourceOf(element) : inlineTag(element, context);
};

const inlineOf = (node: Node, context: Context): string => {
  if (isText(node)) {
    return node.data;
  }

  if (!isElement(node)) {
    return "";
  }

  return isBlock(node)
    ? blocksOf(node, context).join("\n\n")
    : inlineElement(node, context);
};

const indented = (text: string, by: string): string =>
  text
    .split("\n")
    .map((line, index) => (index === 0 || line === "" ? line : `${by}${line}`))
    .join("\n");

const quoted = (blocks: ReadonlyArray<string>): string =>
  blocks
    .join("\n\n")
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

const TASK_MARK: Readonly<Record<string, string>> = {
  done: "[x] ",
  open: "[ ] ",
};

const taskMark = (item: Element): string =>
  Option.getOrElse(
    Option.flatMap(dataOf(item, "task"), (task) =>
      Option.fromUndefinedOr(TASK_MARK[task])
    ),
    () => ""
  );

const listOf = (list: Element, context: Context): string => {
  const ordered = list.tagName === "OL";
  const start = Number(list.getAttribute("start") ?? "1");
  const first = Number.isFinite(start) ? start : 1;
  const items = [...list.children].filter(
    (child) => child.tagName === "LI" && !isCopySkipped(child)
  );

  return items
    .map((item, index) => {
      const marker = ordered ? `${String(first + index)}. ` : "- ";
      const body = `${taskMark(item)}${blocksOf(item, context).join("\n")}`;

      return `${marker}${indented(body, " ".repeat(marker.length))}`;
    })
    .join("\n");
};

const cellText = (cell: Element, context: Context): string =>
  inlineChildren(cell, context)
    .replaceAll("\n", " ")
    .replaceAll("|", String.raw`\|`)
    .trim();

const tableOf = (table: Element, context: Context): string => {
  const rows = [...table.querySelectorAll("tr")]
    .map((row) =>
      [...row.children]
        .filter((cell) => cell.tagName === "TH" || cell.tagName === "TD")
        .map((cell) => cellText(cell, context))
    )
    .filter((cells) => cells.length > 0);
  const [header, ...body] = rows;

  if (header === undefined) {
    return "";
  }

  const line = (cells: ReadonlyArray<string>) =>
    `| ${header.map((_, index) => cells[index] ?? "").join(" | ")} |`;

  return [
    line(header),
    `| ${header.map(() => "---").join(" | ")} |`,
    ...body.map(line),
  ].join("\n");
};

const HEADING_LEVEL: Readonly<Record<string, number>> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
};

type BlockView = (element: Element, context: Context) => ReadonlyArray<string>;

const paragraph: BlockView = (element, context) => [
  inlineChildren(element, context).trim(),
];

const list: BlockView = (element, context) => [listOf(element, context)];

const TAG_BLOCK: Readonly<Record<string, BlockView>> = {
  P: paragraph,
  SUMMARY: paragraph,
  UL: list,
  OL: list,
  PRE: (element, context) => [fenced(visibleTextOf(element), context.language)],
  BLOCKQUOTE: (element, context) => [quoted(containerBlocks(element, context))],
  TABLE: (element, context) => [tableOf(element, context)],
  HR: () => ["---"],
};

const SLOT_BLOCK: Readonly<Record<string, BlockView>> = {
  "code-block": (element) =>
    containerBlocks(element, {
      language: Option.getOrElse(
        Option.filter(dataOf(element, "language"), (name) => name !== "text"),
        () => ""
      ),
    }),
  "markdown-alert": (element, context) => [
    quoted([
      `[!${Option.getOrElse(dataOf(element, "alert"), () => "note").toUpperCase()}]`,
      ...containerBlocks(element, context),
    ]),
  ],
  "markdown-math": (element) => [mathSourceOf(element)],
};

const headingBlock = (
  element: Element,
  context: Context
): Option.Option<ReadonlyArray<string>> =>
  Option.map(
    Option.fromUndefinedOr(HEADING_LEVEL[element.tagName]),
    (level) => [
      `${"#".repeat(level)} ${inlineChildren(element, context).trim()}`,
    ]
  );

const blockElement = (
  element: Element,
  context: Context
): ReadonlyArray<string> => {
  const view = Option.orElse(
    Option.flatMap(dataOf(element, "slot"), (slot) =>
      Option.fromUndefinedOr(SLOT_BLOCK[slot])
    ),
    () => Option.fromUndefinedOr(TAG_BLOCK[element.tagName])
  );

  return Option.match(view, {
    onSome: (shown) => shown(element, context),
    onNone: () =>
      Option.getOrElse(headingBlock(element, context), () =>
        containerBlocks(element, context)
      ),
  });
};

const containerBlocks = (
  parent: Node,
  context: Context
): ReadonlyArray<string> => {
  const blocks: Array<string> = [];
  let run = "";
  const flush = () => {
    if (run.trim() !== "") {
      blocks.push(run.trim());
    }

    run = "";
  };

  for (const child of parent.childNodes) {
    if (isElement(child) && isCopySkipped(child)) {
      continue;
    }

    if (isElement(child) && isBlock(child)) {
      flush();
      blocks.push(...blockElement(child, context));
    } else {
      run += inlineOf(child, context);
    }
  }

  flush();

  return blocks.filter((block) => block.trim() !== "");
};

const blocksOf = (node: Node, context: Context): ReadonlyArray<string> =>
  isElement(node) && isBlock(node)
    ? blockElement(node, context).filter((block) => block.trim() !== "")
    : containerBlocks(node, context);

export const markdownOf = (node: Node): string =>
  blocksOf(node, NO_CONTEXT).join("\n\n");

const withoutSkipped = (node: Node): Node => {
  const copy = node.cloneNode(true);

  if (copy instanceof Element || copy instanceof DocumentFragment) {
    for (const element of copy.querySelectorAll(SKIPPED_SELECTOR)) {
      if (!isChip(element)) {
        element.remove();
      }
    }
  }

  return copy;
};

const htmlOf = (node: Node): string => {
  const holder = document.createElement("div");

  holder.append(withoutSkipped(node));

  return holder.innerHTML;
};

export interface CopiedSelection {
  readonly markdown: string;
  readonly html: string;
}

const elementOf = (node: Node): Option.Option<Element> =>
  isElement(node)
    ? Option.some(node)
    : Option.fromNullishOr(node.parentElement);

const inContext = (inner: Element, root: Element, held: Node): Node => {
  let wrappedNode = held;

  for (
    let ancestor: Element | null = inner;
    ancestor !== null && ancestor !== root;
    ancestor = ancestor.parentElement
  ) {
    const shell = ancestor.cloneNode(false);

    if (shell instanceof Element) {
      shell.append(wrappedNode);
      wrappedNode = shell;
    }
  }

  return wrappedNode;
};

export const selectionMarkdown = (
  range: Range,
  root: Element
): Option.Option<CopiedSelection> => {
  const common = range.commonAncestorContainer;

  if (range.collapsed || isText(common) || !root.contains(common)) {
    return Option.none();
  }

  return Option.flatMap(elementOf(common), (inner) => {
    if (inner.closest("pre, textarea, input") !== null) {
      return Option.none();
    }

    const held = inContext(inner, root, range.cloneContents());
    const markdown = markdownOf(held);

    return markdown.trim() === ""
      ? Option.none()
      : Option.some({ markdown, html: htmlOf(held) });
  });
};

const copiedFrom = (rootSelector: string): Option.Option<CopiedSelection> => {
  const root = document.querySelector(rootSelector);
  const selection = document.getSelection();

  if (root === null || selection === null || selection.rangeCount === 0) {
    return Option.none();
  }

  return selectionMarkdown(selection.getRangeAt(0), root);
};

export const markdownCopies = (rootSelector: string): Stream.Stream<never> =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();

        document.addEventListener(
          "copy",
          (event) => {
            if (event.clipboardData === null) {
              return;
            }

            const { clipboardData } = event;

            Option.match(copiedFrom(rootSelector), {
              onNone: () => {},
              onSome: (copied) => {
                event.preventDefault();
                clipboardData.setData("text/plain", copied.markdown);
                clipboardData.setData("text/html", copied.html);
              },
            });
          },
          { signal: controller.signal }
        );

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );
