import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { AttachmentRef } from "@cairn/domain/Types";
import { Effect, Match, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { DownloadAttachment } from "../../queries/BrainCommands.ts";
import type { DirectoryListing } from "../../queries/BrainWire.ts";
import { CopyText } from "../../queries/ClientCommands.ts";
import type { FilePreview } from "../../queries/FileQueries.ts";
import {
  ATTACHMENT_KIND_LABEL,
  AttachmentPreviewQuery,
  FilePreviewQuery,
} from "../../queries/FileQueries.ts";
import { callFailureText } from "../Describe.ts";
import type { CallFailure } from "../Describe.ts";
import {
  chatMarkdown,
  highlightedLines,
  toolbarButton,
} from "./ChatMarkdown.ts";
import {
  DownloadFolderFile,
  folderDownloadFailureText,
} from "./DownloadFolderFile.ts";
import {
  basenameOf,
  FileTarget,
  formatPosition,
  fullPathOf,
  parentOf,
} from "./FileLinks.ts";
import { formatBytes } from "./ImageFit.ts";
import { folderImageView } from "./MarkdownImage.ts";
import { highlight, languageOfPath } from "./SyntaxHighlight.ts";

export const FilePreviewMessage = UiSchema.TaggedEnum({
  ClickedOpen: { target: FileTarget },
  ClickedImage: { url: Schema.String, alt: Schema.String },
  ToggledSource: {},
  ToggledWrap: {},
  ToggledBlockWrap: { key: Schema.String },
  ClickedCopy: { key: Schema.String, text: Schema.String },
  Copied: { key: Schema.String },
  ClearedCopy: { key: Schema.String },
  ClickedDownload: {},
  FailedDownload: { reason: Schema.String },
  ClickedDownloadFile: { path: Schema.String },
  Ignored: {},
});

export type FilePreviewMessage = typeof FilePreviewMessage.Type;

export const FilePreviewEvents = UiSchema.TaggedEnum({
  Opened: { target: FileTarget },
  OpenedImage: { url: Schema.String, alt: Schema.String },
});

export const FilePreviewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  root: Schema.String,
  target: FileTarget,
});

export type FilePreviewProps = typeof FilePreviewProps.Type;

export const FilePreviewModel = Schema.Struct({
  source: Schema.Boolean,
  wrapped: Schema.Boolean,
  wrappedBlocks: Schema.Array(Schema.String),
  copied: Schema.Option(Schema.String),
  failure: Schema.Option(Schema.String),
});

export type FilePreviewModel = typeof FilePreviewModel.Type;

export const FILE_COPIED_FOR = "1500 millis";

export const DELIMITED_ROW_LIMIT = 5000;

export const CopyKey = {
  path: "path",
  fullPath: "full-path",
  position: "position",
  contents: "contents",
} as const;

const FilePreviewDef = Html.component({
  name: "FilePreviewPanel",
  props: FilePreviewProps,
  model: FilePreviewModel,
  message: FilePreviewMessage,
  events: FilePreviewEvents,
  queries: {
    preview: {
      query: FilePreviewQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
        path: props.target.path,
      }),
    },
  },
});

export const ClearFileCopyLater = Command.make(
  "ClearFileCopyLater",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.sleep(FILE_COPIED_FOR).pipe(
      Effect.as(FilePreviewMessage.ClearedCopy({ key }))
    )
);

export const RevealLine = Mount.make(
  "RevealFileLine",
  { args: { path: Schema.String, line: Schema.Finite } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ line }) =>
      Effect.sync(() => {
        globalThis.requestAnimationFrame(() => {
          node
            .querySelector(`[data-line="${String(line)}"]`)
            ?.scrollIntoView({ block: "center" });
        });
      })
    ).pipe(Effect.as(Component.noop))
);

export interface DelimitedRows {
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated: boolean;
}

interface DelimitedCursor {
  rows: Array<Array<string>>;
  row: Array<string>;
  cell: string;
  quoted: boolean;
}

const endCell = (cursor: DelimitedCursor) => {
  cursor.row.push(cursor.cell);
  cursor.cell = "";
};

const endRow = (cursor: DelimitedCursor) => {
  endCell(cursor);
  cursor.rows.push(cursor.row);
  cursor.row = [];
};

const quotedStep = (
  cursor: DelimitedCursor,
  char: string,
  next: string
): number => {
  if (char !== '"') {
    cursor.cell += char;

    return 1;
  }

  if (next === '"') {
    cursor.cell += '"';

    return 2;
  }

  cursor.quoted = false;

  return 1;
};

const plainStep = (
  cursor: DelimitedCursor,
  char: string,
  next: string,
  separator: string
): number => {
  if (char === '"' && cursor.cell === "") {
    cursor.quoted = true;

    return 1;
  }

  if (char === separator) {
    endCell(cursor);

    return 1;
  }

  if (char === "\r" && next === "\n") {
    endRow(cursor);

    return 2;
  }

  if (char === "\n" || char === "\r") {
    endRow(cursor);

    return 1;
  }

  cursor.cell += char;

  return 1;
};

export const parseDelimited = (
  text: string,
  separator: string,
  limit: number = DELIMITED_ROW_LIMIT
): DelimitedRows => {
  const cursor: DelimitedCursor = {
    rows: [],
    row: [],
    cell: "",
    quoted: false,
  };
  let at = 0;

  while (at < text.length && cursor.rows.length <= limit) {
    const char = text.charAt(at);
    const next = text.charAt(at + 1);

    at += cursor.quoted
      ? quotedStep(cursor, char, next)
      : plainStep(cursor, char, next, separator);
  }

  if (cursor.cell !== "" || cursor.row.length > 0) {
    endRow(cursor);
  }

  return {
    rows: cursor.rows.slice(0, limit),
    truncated: cursor.rows.length > limit,
  };
};

export const separatorOf = (path: string): string =>
  path.toLowerCase().endsWith(".tsv") ? "\t" : ",";

export interface Crumb {
  readonly label: string;
  readonly path: string;
}

export const crumbsOf = (root: string, path: string): ReadonlyArray<Crumb> => {
  const segments = path === "" ? [] : path.split("/");

  return [
    { label: basenameOf("", root), path: "" },
    ...segments.map((label, index) => ({
      label,
      path: segments.slice(0, index + 1).join("/"),
    })),
  ];
};

const refusalText: Readonly<Record<string, string>> = {
  outside_folder:
    "This path is outside the thread's folder, so it is not shown.",
  not_found: "Nothing is at this path.",
  no_folder: "This thread has no folder to read files from.",
  not_a_file: "This is not a regular file, so it is not shown.",
  bad_path: "This is not a path the brain can read.",
  bad_request: "This is not a path the brain can read.",
};

export const failureText = (failure: CallFailure): string =>
  Option.match(failure.code ?? Option.none(), {
    onNone: () => callFailureText(failure),
    onSome: (code) => refusalText[code] ?? callFailureText(failure),
  });

const FRESH_MODEL: FilePreviewModel = {
  source: false,
  wrapped: false,
  wrappedBlocks: [],
  copied: Option.none(),
  failure: Option.none(),
};

const toggled = (keys: ReadonlyArray<string>, key: string) =>
  keys.includes(key) ? keys.filter((held) => held !== key) : [...keys, key];

const atTarget = (
  $: { readonly props: FilePreviewProps },
  path: string
): FileTarget => ({ path, line: Option.none(), column: Option.none() });

export const FilePreviewPanelNoDeps = FilePreviewDef.make({
  init: () => FRESH_MODEL,
  update: {
    ClickedOpen: ($, { target }) =>
      $.evolve({ failure: Option.none() }).emit(
        FilePreviewEvents.Opened({ target })
      ),
    ClickedImage: ($, { alt, url }) =>
      $.emit(FilePreviewEvents.OpenedImage({ url, alt })),
    ToggledSource: ($) => $.evolve({ source: !$.model.source }),
    ToggledWrap: ($) => $.evolve({ wrapped: !$.model.wrapped }),
    ToggledBlockWrap: ($, { key }) =>
      $.evolve({ wrappedBlocks: (keys) => toggled(keys, key) }),
    ClickedCopy: ($, { key, text }) =>
      $.run(
        CopyText.make({ text }).pipe(
          Command.match({
            onSuccess: () => FilePreviewMessage.Copied({ key }),
            onFailure: () => FilePreviewMessage.Ignored(),
          })
        )
      ),
    Copied: ($, { key }) =>
      $.evolve({ copied: Option.some(key) }).run(
        ClearFileCopyLater.make({ key })
      ),
    ClearedCopy: ($, { key }) =>
      Option.contains($.model.copied, key)
        ? $.evolve({ copied: Option.none() })
        : $.model,
    ClickedDownload: ($) => $.model,
    FailedDownload: ($, { reason }) =>
      $.evolve({ failure: Option.some(reason) }),
    ClickedDownloadFile: ($, { path }) =>
      $.evolve({ failure: Option.none() }).run(
        DownloadFolderFile.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
          path,
        }).pipe(
          Command.match({
            onSuccess: () => FilePreviewMessage.Ignored(),
            onFailure: (failure) =>
              FilePreviewMessage.FailedDownload({
                reason: folderDownloadFailureText(failure),
              }),
          })
        )
      ),
    Ignored: ($) => $.model,
  },
  view: (h, model) => {
    const { props } = h;
    const { preview } = h.queries;
    const shown = AsyncResult.isSuccess(preview)
      ? Option.some(preview.value)
      : Option.none();

    return h.section
      .attrs({
        "data-slot": "file-preview",
        "data-path": props.target.path,
        "aria-label": `File ${props.target.path === "" ? basenameOf("", props.root) : props.target.path}`,
      })
      .class("flex min-h-0 flex-1 flex-col")
      .children(
        panelHeader(h, props, model, shown),
        Option.isSome(model.failure) &&
          h.p
            .attrs({ role: "alert", "data-slot": "file-preview-failure" })
            .class("px-(--space-3) py-(--space-2) text-tone-failed", TYPE.ui)
            .children(model.failure.value),
        h.div
          .attrs({ "data-slot": "file-preview-body" })
          .class("min-h-0 flex-1 overflow-auto")
          .children(
            AsyncResult.matchWithError(preview, {
              onInitial: () => notice(h, "Opening the file", "status"),
              onError: (failure) => notice(h, failureText(failure), "alert"),
              onDefect: () =>
                notice(h, "The file could not be opened.", "alert"),
              onSuccess: ({ value }) => previewBody(h, props, model, value),
            })
          )
      );
  },
});

const notice = (
  h: Html.H<FilePreviewMessage>,
  text: string,
  role: "status" | "alert"
) =>
  h.p
    .attrs({ role, "data-slot": "file-preview-notice" })
    .class(
      "p-(--space-4)",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.ui
    )
    .children(text);

const breadcrumbs = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps
) => {
  const crumbs = crumbsOf(props.root, props.target.path);

  return h.nav
    .attrs({
      "aria-label": "Path",
      title: fullPathOf(props.root, props.target.path),
    })
    .class("min-w-0 flex-1")
    .children(
      h.ol
        .class(
          "flex min-w-0 items-center gap-0.5 overflow-x-auto whitespace-nowrap font-(family-name:--font-code)",
          TYPE.small
        )
        .children(
          crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;

            return h.li
              .key(crumb.path === "" ? "/" : crumb.path)
              .class("flex shrink-0 items-center gap-0.5")
              .children(
                index > 0 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("text-ink-3")
                    .children("/"),
                last
                  ? h.span
                      .attr("aria-current", "page")
                      .class("px-1 text-ink-1")
                      .children(crumb.label)
                  : h.button
                      .attrs({ type: "button", title: `Open ${crumb.label}` })
                      .class(
                        classNames(
                          "cursor-pointer rounded-(--radius-small) px-1 text-ink-3 hover:bg-select-2 hover:text-ink-1",
                          FOCUS_RING
                        )
                      )
                      .on(
                        "click",
                        FilePreviewMessage.ClickedOpen({
                          target: atTarget({ props }, crumb.path),
                        })
                      )
                      .children(crumb.label)
              );
          })
        )
    );
};

const hasRendering = (value: FilePreview): boolean =>
  value._tag === "Text" && value.kind !== "text";

const copyButtons = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps,
  model: FilePreviewModel,
  value: Option.Option<FilePreview>
) => {
  const relative = props.target.path === "" ? "." : props.target.path;
  const copies: ReadonlyArray<readonly [string, string, string]> = [
    [CopyKey.path, "Path", relative],
    [CopyKey.fullPath, "Full path", fullPathOf(props.root, props.target.path)],
    ...(Option.isSome(props.target.line)
      ? [[CopyKey.position, "Line", formatPosition(props.target)] as const]
      : []),
    ...(Option.isSome(value) && value.value._tag === "Text"
      ? [[CopyKey.contents, "Contents", value.value.content] as const]
      : []),
  ];

  return copies.map(([key, label, text]) => {
    const copied = Option.contains(model.copied, key);

    return toolbarButton(
      h,
      copied ? `Copied ${label.toLowerCase()}` : `Copy ${label.toLowerCase()}`,
      copied ? "Check" : "Copy",
      FilePreviewMessage.ClickedCopy({ key, text }),
      Option.none(),
      Option.some(label)
    );
  });
};

const panelHeader = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps,
  model: FilePreviewModel,
  value: Option.Option<FilePreview>
) => {
  const rendering = Option.exists(value, hasRendering);
  const textual = Option.exists(
    value,
    (shown) => shown._tag === "Text" && (model.source || shown.kind === "text")
  );
  const external = Option.flatMap(value, (shown) => {
    if (shown._tag === "Media") {
      return Option.some(shown.url);
    }

    return shown._tag === "Text" ? shown.url : Option.none();
  });

  return h.header
    .class(
      "flex flex-col gap-(--space-2) border-b border-stroke-1 px-(--space-3) py-(--space-2)"
    )
    .children(
      h.div
        .class("flex items-center gap-(--space-2)")
        .children(
          h.span
            .class("shrink-0 text-ink-3")
            .children(
              Icon(
                h,
                Option.exists(value, (shown) => shown._tag === "Directory")
                  ? "FolderOpen"
                  : "File",
                "small"
              )
            ),
          breadcrumbs(h, props)
        ),
      h.div
        .attrs({ role: "toolbar", "aria-label": "File actions" })
        .class("flex flex-wrap items-center gap-0.5")
        .children(
          rendering &&
            toolbarButton(
              h,
              model.source ? "Show rendered" : "Show source",
              model.source ? "Eye" : "SquareTerminal",
              FilePreviewMessage.ToggledSource(),
              Option.some(model.source),
              Option.some("Source")
            ),
          textual &&
            toolbarButton(
              h,
              model.wrapped ? "Stop wrapping lines" : "Wrap lines",
              "WrapText",
              FilePreviewMessage.ToggledWrap(),
              Option.some(model.wrapped),
              Option.some("Wrap")
            ),
          copyButtons(h, props, model, value),
          Option.isSome(external) &&
            h.a
              .attrs({
                href: external.value,
                target: "_blank",
                rel: "noopener noreferrer",
                title: "Open in a new tab",
              })
              .class(
                classNames(
                  "inline-flex h-6 items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-3 hover:bg-select-2 hover:text-ink-1",
                  TYPE.micro,
                  FOCUS_RING
                )
              )
              .children(Icon(h, "Globe", "small"), "New tab")
        )
    );
};

interface ShownFile {
  readonly path: string;
  readonly line: Option.Option<number>;
  readonly folder: Option.Option<FilePreviewProps>;
}

const shownInFolder = (props: FilePreviewProps): ShownFile => ({
  path: props.target.path,
  line: props.target.line,
  folder: Option.some(props),
});

const sourceView = (
  h: Html.H<FilePreviewMessage>,
  file: ShownFile,
  model: FilePreviewModel,
  content: string
) => {
  const lines = highlightedLines(
    h,
    highlight(content, languageOfPath(file.path))
  );
  const line = Option.getOrElse(file.line, () => 0);
  const frame = h.div
    .attrs({
      "data-slot": "file-source",
      "data-wrapped": model.wrapped ? "true" : "false",
    })
    .class("file-source");

  return (
    line > 0 ? frame.onMount(RevealLine({ path: file.path, line })) : frame
  ).children(
    h.pre.children(
      h.code.children(
        lines.map((shown, index) => {
          const number = index + 1;

          return h.span
            .key(String(number))
            .attrs({
              "data-line": String(number),
              "data-target": number === line ? "true" : undefined,
            })
            .class("file-line")
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("file-line-number")
                .children(String(number)),
              shown
            );
        })
      )
    )
  );
};

const delimitedView = (
  h: Html.H<FilePreviewMessage>,
  path: string,
  content: string
) => {
  const parsed = parseDelimited(content, separatorOf(path));
  const [head = [], ...body] = parsed.rows;
  const width = Math.max(0, ...parsed.rows.map((row) => row.length));
  const padded = (row: ReadonlyArray<string>) =>
    Array.from({ length: width }, (_, index) => row[index] ?? "");

  return h.div
    .class("file-table")
    .children(
      h.table.children(
        h.thead.children(
          h.tr.children(padded(head).map((cell) => h.th.children(cell)))
        ),
        h.tbody.children(
          body.map((row) =>
            h.tr.children(padded(row).map((cell) => h.td.children(cell)))
          )
        )
      ),
      parsed.truncated &&
        h.p
          .class("p-(--space-3) text-ink-3", TYPE.small)
          .children(`Showing the first ${String(DELIMITED_ROW_LIMIT)} rows.`)
    );
};

const markdownView = (
  h: Html.H<FilePreviewMessage>,
  shown: ShownFile,
  model: FilePreviewModel,
  content: string
) =>
  h.div.class("p-(--space-4)").children(
    chatMarkdown(
      h,
      content,
      {
        scope: `file:${shown.path}`,
        copied: model.copied,
        wrapped: new Set(model.wrappedBlocks),
        onCopy: (key, text) => FilePreviewMessage.ClickedCopy({ key, text }),
        onToggleWrap: (key) => FilePreviewMessage.ToggledBlockWrap({ key }),
        onOpenImage: (url, alt) =>
          FilePreviewMessage.ClickedImage({ url, alt }),
        files: Option.map(shown.folder, (props) => ({
          folder: { root: props.root, baseDir: parentOf(props.target.path) },
          onOpen: (target: FileTarget) =>
            FilePreviewMessage.ClickedOpen({ target }),
          onDownload: Option.some((target: FileTarget) =>
            FilePreviewMessage.ClickedDownloadFile({ path: target.path })
          ),
        })),
        elsewhere: Option.none(),
        folderImage: Option.map(shown.folder, (props) =>
          folderImageView<FilePreviewMessage>(props, (url, alt) =>
            FilePreviewMessage.ClickedImage({ url, alt })
          )
        ),
        threads: Option.none(),
        runInTerminal: Option.none(),
      },
      false
    )
  );

const frameView = (
  h: Html.H<FilePreviewMessage>,
  url: string,
  title: string,
  sandbox: Option.Option<string>
) =>
  h.iframe
    .attrs({
      src: url,
      title,
      sandbox: Option.getOrUndefined(sandbox),
      referrerpolicy: "no-referrer",
      "data-slot": "file-frame",
    })
    .class("block h-full min-h-[60vh] w-full border-0 bg-white");

const truncatedNote = (h: Html.H<FilePreviewMessage>, sizeBytes: number) =>
  h.p
    .attrs({ role: "status", "data-slot": "file-truncated" })
    .class(
      "border-b border-stroke-1 bg-tone-waiting-wash px-(--space-4) py-(--space-2) text-ink-2",
      TYPE.small
    )
    .children(
      `This file is ${formatBytes(sizeBytes)}. Only its first 1 MiB is shown.`
    );

const textBody = (
  h: Html.H<FilePreviewMessage>,
  shown: ShownFile,
  model: FilePreviewModel,
  value: typeof FilePreview.cases.Text.Type
) => {
  const rendered = () => {
    if (model.source || value.kind === "text") {
      return sourceView(h, shown, model, value.content);
    }

    if (value.kind === "markdown") {
      return markdownView(h, shown, model, value.content);
    }

    if (value.kind === "delimited") {
      return delimitedView(h, value.path, value.content);
    }

    return Option.match(value.url, {
      onNone: () => sourceView(h, shown, model, value.content),
      onSome: (url) =>
        frameView(
          h,
          url,
          `Preview of ${value.path}`,
          Option.some("allow-scripts allow-forms")
        ),
    });
  };

  return h.div
    .class("flex min-h-full flex-col")
    .children(value.truncated && truncatedNote(h, value.sizeBytes), rendered());
};

const listingView = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps,
  listing: DirectoryListing
) =>
  h.div.class("flex flex-col").children(
    h.ul
      .attrs({ "aria-label": "Folder contents", "data-slot": "file-listing" })
      .class("flex flex-col py-(--space-1)")
      .children(
        Option.isSome(listing.parent) &&
          listingRow(
            h,
            props,
            "..",
            listing.parent.value,
            "CornerLeftUp",
            Option.none(),
            "Open the parent folder"
          ),
        listing.entries.map((entry) =>
          listingRow(
            h,
            props,
            entry.name,
            entry.path,
            entry.kind === "directory" ? "Folder" : "File",
            entry.sizeBytes,
            `Open ${entry.path}`
          )
        )
      ),
    listing.entries.length === 0 &&
      notice(h, "This folder is empty.", "status"),
    listing.truncated &&
      h.p
        .class("px-(--space-4) py-(--space-2) text-ink-3", TYPE.small)
        .children("This folder holds more entries than are shown.")
  );

const listingRow = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps,
  name: string,
  path: string,
  icon: IconName,
  sizeBytes: Option.Option<number>,
  label: string
) =>
  h.li.key(`${name}:${path}`).children(
    h.button
      .attrs({
        type: "button",
        "aria-label": label,
        "data-slot": "file-listing-entry",
        "data-path": path,
      })
      .class(
        classNames(
          "flex w-full cursor-pointer items-center gap-(--space-2) px-(--space-4) py-(--space-1-5) text-start text-ink-1 hover:bg-select-1",
          TYPE.ui,
          FOCUS_RING
        )
      )
      .on(
        "click",
        FilePreviewMessage.ClickedOpen({ target: atTarget({ props }, path) })
      )
      .children(
        h.span.class("shrink-0 text-ink-3").children(Icon(h, icon, "small")),
        h.span
          .class("min-w-0 flex-1 truncate font-(family-name:--font-code)")
          .children(name),
        Option.isSome(sizeBytes) &&
          h.span
            .class("shrink-0 text-ink-3 tabular-nums", TYPE.small)
            .children(formatBytes(sizeBytes.value))
      )
  );

const mediaBody = (
  h: Html.H<FilePreviewMessage>,
  value: typeof FilePreview.cases.Media.Type
) => {
  if (value.kind === "pdf") {
    return frameView(h, value.url, `PDF ${value.path}`, Option.none());
  }

  const alt = basenameOf(value.path, "");

  return h.div.class("flex justify-center p-(--space-4)").children(
    h.button
      .attrs({ type: "button", "aria-label": `Enlarge ${alt}` })
      .class(classNames("cursor-zoom-in", FOCUS_RING))
      .on("click", FilePreviewMessage.ClickedImage({ url: value.url, alt }))
      .children(
        h.img
          .attrs({
            src: value.url,
            alt,
            crossorigin: "anonymous",
            decoding: "async",
            referrerpolicy: "no-referrer",
          })
          .class(
            "max-h-[70vh] max-w-full rounded-(--radius-medium) border border-stroke-1"
          )
      )
  );
};

const previewBody = (
  h: Html.H<FilePreviewMessage>,
  props: FilePreviewProps,
  model: FilePreviewModel,
  value: FilePreview
) =>
  Match.valueTags(value, {
    Text: (text) => textBody(h, shownInFolder(props), model, text),
    Media: (media) => mediaBody(h, media),
    Binary: ({ sizeBytes }) =>
      notice(
        h,
        `This is a binary file (${formatBytes(sizeBytes)}), so it is not shown.`,
        "status"
      ),
    Directory: ({ listing }) => listingView(h, props, listing),
  });

export const AttachmentPreviewProps = Schema.Struct({
  brainId: BrainId,
  attachment: AttachmentRef,
});

export type AttachmentPreviewProps = typeof AttachmentPreviewProps.Type;

const AttachmentPreviewDef = Html.component({
  name: "AttachmentPreviewPanel",
  props: AttachmentPreviewProps,
  model: FilePreviewModel,
  message: FilePreviewMessage,
  events: FilePreviewEvents,
  queries: {
    preview: {
      query: AttachmentPreviewQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        attachment: props.attachment,
      }),
    },
  },
});

const shownAttachment = (attachment: AttachmentRef): ShownFile => ({
  path: attachment.name,
  line: Option.none(),
  folder: Option.none(),
});

export const attachmentMetaOf = (attachment: AttachmentRef): string =>
  `${ATTACHMENT_KIND_LABEL[attachment.kind]} · ${formatBytes(attachment.sizeBytes)}`;

const attachmentHeader = (
  h: Html.H<FilePreviewMessage>,
  attachment: AttachmentRef,
  model: FilePreviewModel,
  value: Option.Option<FilePreview>
) => {
  const rendering = Option.exists(value, hasRendering);
  const text = Option.flatMap(value, (shown) =>
    shown._tag === "Text" ? Option.some(shown) : Option.none()
  );
  const textual = Option.exists(
    text,
    (shown) => model.source || shown.kind === "text"
  );
  const external = Option.flatMap(value, (shown) =>
    shown._tag === "Media" ? Option.some(shown.url) : Option.none()
  );
  const copied = Option.contains(model.copied, CopyKey.contents);

  return h.header
    .class(
      "flex flex-col gap-(--space-2) border-b border-stroke-1 px-(--space-3) py-(--space-2)"
    )
    .children(
      h.div
        .class("flex min-w-0 items-center gap-(--space-2)")
        .children(
          h.span
            .class("shrink-0 text-ink-3")
            .children(Icon(h, "File", "small")),
          h.span
            .attr("title", attachment.name)
            .class("min-w-0 truncate text-ink-1", TYPE.small)
            .children(attachment.name),
          h.span
            .attr("data-slot", "attachment-meta")
            .class("shrink-0 text-ink-3 tabular-nums", TYPE.micro)
            .children(attachmentMetaOf(attachment))
        ),
      h.div
        .attrs({ role: "toolbar", "aria-label": "Attachment actions" })
        .class("flex flex-wrap items-center gap-0.5")
        .children(
          rendering &&
            toolbarButton(
              h,
              model.source ? "Show rendered" : "Show source",
              model.source ? "Eye" : "SquareTerminal",
              FilePreviewMessage.ToggledSource(),
              Option.some(model.source),
              Option.some("Source")
            ),
          textual &&
            toolbarButton(
              h,
              model.wrapped ? "Stop wrapping lines" : "Wrap lines",
              "WrapText",
              FilePreviewMessage.ToggledWrap(),
              Option.some(model.wrapped),
              Option.some("Wrap")
            ),
          Option.isSome(text) &&
            toolbarButton(
              h,
              copied ? "Copied contents" : "Copy contents",
              copied ? "Check" : "Copy",
              FilePreviewMessage.ClickedCopy({
                key: CopyKey.contents,
                text: text.value.content,
              }),
              Option.none(),
              Option.some("Contents")
            ),
          toolbarButton(
            h,
            `Download ${attachment.name}`,
            "ArrowDownToLine",
            FilePreviewMessage.ClickedDownload(),
            Option.none(),
            Option.some("Download")
          ),
          Option.isSome(external) &&
            h.a
              .attrs({
                href: external.value,
                target: "_blank",
                rel: "noopener noreferrer",
                title: "Open in a new tab",
              })
              .class(
                classNames(
                  "inline-flex h-6 items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-3 hover:bg-select-2 hover:text-ink-1",
                  TYPE.micro,
                  FOCUS_RING
                )
              )
              .children(Icon(h, "Globe", "small"), "New tab")
        ),
      Option.isSome(model.failure) &&
        h.p
          .attrs({ role: "alert", "data-slot": "attachment-failure" })
          .class("text-tone-failed", TYPE.small)
          .children(model.failure.value)
    );
};

const NOT_SHOWN =
  "This attachment cannot be shown here. Download it to open it.";

const attachmentBody = (
  h: Html.H<FilePreviewMessage>,
  attachment: AttachmentRef,
  model: FilePreviewModel,
  value: FilePreview
) =>
  Match.valueTags(value, {
    Text: (text) => textBody(h, shownAttachment(attachment), model, text),
    Media: (media) => mediaBody(h, media),
    Binary: () => notice(h, NOT_SHOWN, "status"),
    Directory: () => notice(h, NOT_SHOWN, "status"),
  });

export const AttachmentPreviewPanelNoDeps = AttachmentPreviewDef.make({
  init: () => FRESH_MODEL,
  update: {
    ClickedOpen: ($) => $.model,
    ClickedImage: ($, { alt, url }) =>
      $.emit(FilePreviewEvents.OpenedImage({ url, alt })),
    ToggledSource: ($) => $.evolve({ source: !$.model.source }),
    ToggledWrap: ($) => $.evolve({ wrapped: !$.model.wrapped }),
    ToggledBlockWrap: ($, { key }) =>
      $.evolve({ wrappedBlocks: (keys) => toggled(keys, key) }),
    ClickedCopy: ($, { key, text }) =>
      $.run(
        CopyText.make({ text }).pipe(
          Command.match({
            onSuccess: () => FilePreviewMessage.Copied({ key }),
            onFailure: () => FilePreviewMessage.Ignored(),
          })
        )
      ),
    Copied: ($, { key }) =>
      $.evolve({ copied: Option.some(key) }).run(
        ClearFileCopyLater.make({ key })
      ),
    ClearedCopy: ($, { key }) =>
      Option.contains($.model.copied, key)
        ? $.evolve({ copied: Option.none() })
        : $.model,
    ClickedDownload: ($) =>
      $.evolve({ failure: Option.none() }).run(
        DownloadAttachment.make({
          brainId: $.props.brainId,
          attachmentId: $.props.attachment.id,
        }).pipe(
          Command.match({
            onSuccess: () => FilePreviewMessage.Ignored(),
            onFailure: (failure) =>
              FilePreviewMessage.FailedDownload({
                reason: `The attachment did not download. ${callFailureText(failure)}`,
              }),
          })
        )
      ),
    FailedDownload: ($, { reason }) =>
      $.evolve({ failure: Option.some(reason) }),
    ClickedDownloadFile: ($) => $.model,
    Ignored: ($) => $.model,
  },
  view: (h, model) => {
    const { attachment } = h.props;
    const { preview } = h.queries;
    const shown = AsyncResult.isSuccess(preview)
      ? Option.some(preview.value)
      : Option.none();

    return h.section
      .attrs({
        "data-slot": "attachment-preview",
        "data-attachment": attachment.id,
        "aria-label": `Attachment ${attachment.name}`,
      })
      .class("flex min-h-0 flex-1 flex-col")
      .children(
        attachmentHeader(h, attachment, model, shown),
        h.div
          .attrs({ "data-slot": "file-preview-body" })
          .class("min-h-0 flex-1 overflow-auto")
          .children(
            AsyncResult.matchWithError(preview, {
              onInitial: () => notice(h, "Opening the attachment", "status"),
              onError: (failure) => notice(h, failureText(failure), "alert"),
              onDefect: () =>
                notice(h, "The attachment could not be opened.", "alert"),
              onSuccess: ({ value }) =>
                attachmentBody(h, attachment, model, value),
            })
          )
      );
  },
});
