// The diff panel: a sheet over the right of the thread page with the turn's (or the whole
// thread's) changes as a unified diff, its files listed as a tree beside it on wide screens and
// above it on narrow ones. The patch comes from the brain's checkpoint refs and is parsed here
// (client-logic's `parsePatch`, ported from cairn-v1's apps/web/src/patch.ts at 1a5cd4a); each
// file's lines are colored by the transcript's lazy shiki grammars once they load.
// Layout follows t3code's DiffPanel (github.com/pingdotgg/t3code,
// apps/web/src/components/DiffPanel.tsx at fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92) in spirit only:
// a header with the scope and whitespace switches and a close button; no split view (D31). A patch
// is parsed once, outside the Model; each file is an `h.lazy` view that redraws only when its own
// lines, tokens or selection change; a file's shown lines are tokenized together into the
// transcript's token cache by the file's mount, a slice at a time, never by a render; and the panel
// shows at most `MAX_TOTAL_LINES` lines across its files.
//
// This module is the panel's own chunk (plan D46): the thread page loads `DiffPanelComponent` with
// `Component.lazy` the first time the panel opens, and imports nothing from here statically.

import { buildTurnDiffTree, parsePatch } from "@cairn/client-logic/DiffTree";
import type {
  DiffTreeNode,
  PatchFile,
  PatchHunk,
  PatchLine,
} from "@cairn/client-logic/DiffTree";
import { Option, Stream } from "effect";
import { Mount, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import { cachedTokensOf, languageOf } from "../timeline/markdown/Highlight.ts";
import type { TokenLines } from "../timeline/markdown/Highlight.ts";
import type { Child } from "../ui/Child.ts";
import { X } from "../ui/Phosphor.ts";
import { diffStatLabel, hasNonZeroStat } from "./Card.ts";
import {
  fileElementId,
  fileElementRef,
  highlightMessage,
  LoadDiffHighlighting,
} from "./Command.ts";
import { DiffPanelEvents, DiffPanelMessage } from "./Message.ts";
import { DiffLoad, DiffPanelModel, DiffPanelProps } from "./Model.ts";
import type { DiffScope } from "./Model.ts";
import { button, buttonDefaults } from "./PanelButton.ts";
import { initFromProps, update } from "./Update.ts";

type H = Html.H<DiffPanelMessage>;

type Node = Child<DiffPanelMessage>;

/** The most lines one file renders; the rest is summarized, so a huge file cannot stall the page. */
export const MAX_RENDERED_LINES = 2000;

/**
 * The most lines the panel renders across its files, two files at their limit; files past it show
 * their header and a count, so a patch of many files cannot stall the page either.
 */
export const MAX_TOTAL_LINES = 4000;

const BASENAMES: ReadonlyMap<string, string> = new Map([
  ["dockerfile", "dockerfile"],
  ["makefile", "bash"],
]);

/** The grammar for a path, from its extension or its name. */
export const languageOfPath = (path: string): Option.Option<string> => {
  const base = (path.split("/").at(-1) ?? path).toLowerCase();
  const named = BASENAMES.get(base);

  if (named !== undefined) {
    return languageOf(named);
  }

  const dot = base.lastIndexOf(".");

  return dot <= 0 ? Option.none() : languageOf(base.slice(dot + 1));
};

const SIGN: Readonly<Record<PatchLine["kind"], string>> = {
  added: "+",
  removed: "-",
  context: " ",
  note: "\\",
};

const LINE_CLASS: Readonly<Record<PatchLine["kind"], string>> = {
  added: "bg-diff-addition/10",
  removed: "bg-diff-deletion/10",
  context: "",
  note: "text-muted-foreground italic",
};

const numberCell = (h: H, value: Option.Option<number>) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      "w-10 shrink-0 select-none pr-2 text-right text-muted-foreground/70 tabular-nums"
    )
    .children(Option.match(value, { onNone: () => "", onSome: String }));

const tokenContent = (
  h: H,
  line: PatchLine,
  tokens: Option.Option<TokenLines>,
  index: number
): ReadonlyArray<Node> =>
  Option.match(
    Option.flatMap(tokens, (lines) => Option.fromNullishOr(lines[index])),
    {
      onNone: () => [line.text === "" ? " " : line.text],
      onSome: (pieces) =>
        pieces.map((token) =>
          Option.isNone(token.light) && Option.isNone(token.dark)
            ? token.content
            : h.span
                .class("text-(--shiki-light) dark:text-(--shiki-dark)")
                .style({
                  "--shiki-light": Option.getOrUndefined(token.light),
                  "--shiki-dark": Option.getOrUndefined(token.dark),
                })
                .children(token.content)
        ),
    }
  );

/** A hunk as shown: its lines within the budget, and where its code lines start in the file's code. */
interface ShownHunk {
  readonly hunk: PatchHunk;
  readonly lines: ReadonlyArray<PatchLine>;
  readonly codeStart: number;
}

/** A file as the panel shows it, derived once per patch. */
interface ShownFile {
  readonly file: PatchFile;
  readonly language: Option.Option<string>;
  readonly hunks: ReadonlyArray<ShownHunk>;
  /** The shown lines that are code (not `\ No newline` notes), one string tokenized together. */
  readonly code: string;
  /** Lines in the file's hunks, shown or not. */
  readonly total: number;
  readonly shown: number;
}

const showFile = (file: PatchFile, budget: number): ShownFile => {
  const hunks: Array<ShownHunk> = [];
  const code: Array<string> = [];
  let left = budget;

  for (const hunk of file.hunks) {
    const lines = hunk.lines.slice(0, Math.max(0, left));

    hunks.push({ hunk, lines, codeStart: code.length });
    code.push(
      ...lines.flatMap((line) => (line.kind === "note" ? [] : [line.text]))
    );
    left -= hunk.lines.length;
  }

  const total = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);

  return {
    file,
    language: languageOfPath(file.path),
    hunks,
    code: code.join("\n"),
    total,
    shown: Math.min(total, Math.max(0, budget)),
  };
};

/** A patch parsed for the panel: its files as shown within the budgets, and their tree. */
interface ParsedPatch {
  readonly patch: string;
  /** Bumped for every new patch: file elements are keyed by it, so their Mounts run again. */
  readonly generation: number;
  readonly files: ReadonlyArray<ShownFile>;
  readonly tree: ReadonlyArray<DiffTreeNode>;
}

/** The last patch parsed; the view parses once per patch, not once per render. */
const parsed = new Map<"last", ParsedPatch>();

/** `patch` parsed for the panel: the same object while the patch is the same. */
export const parsedPatch = (patch: string): ParsedPatch => {
  const last = parsed.get("last");

  if (last?.patch === patch) {
    return last;
  }

  const files = parsePatch(patch);
  let left = MAX_TOTAL_LINES;

  const shown = files.map((file) => {
    const view = showFile(file, Math.min(MAX_RENDERED_LINES, left));

    left -= view.shown;

    return view;
  });

  const next = {
    patch,
    generation: (last?.generation ?? 0) + 1,
    files: shown,
    tree: buildTurnDiffTree(
      files.map((file) => ({ path: file.path, ...file.stat }))
    ),
  };

  parsed.set("last", next);

  return next;
};

const hunkView = (
  h: H,
  shown: ShownHunk,
  tokens: Option.Option<TokenLines>
) => {
  let codeIndex = shown.codeStart - 1;

  return h.div.attr("data-slot", "diff-hunk").children(
    h.div
      .class("bg-muted/40 px-3 py-1 font-mono text-muted-foreground text-xs")
      .children(shown.hunk.header),
    ...shown.lines.map((line) => {
      codeIndex += line.kind === "note" ? 0 : 1;

      const content =
        line.kind === "note"
          ? [line.text]
          : tokenContent(h, line, tokens, codeIndex);

      return h.div
        .attr("data-kind", line.kind)
        .class(`flex min-w-fit ${LINE_CLASS[line.kind]}`)
        .children(
          numberCell(h, line.oldNumber),
          numberCell(h, line.newNumber),
          h.span
            .attr("aria-hidden", "true")
            .class("w-4 shrink-0 select-none text-muted-foreground")
            .children(SIGN[line.kind]),
          h.span
            .class("whitespace-pre pr-3")
            .children(
              line.kind === "added" &&
                h.span.class("sr-only").children("Added: "),
              line.kind === "removed" &&
                h.span.class("sr-only").children("Removed: "),
              ...content
            )
        );
    })
  );
};

const STATUS_LABEL: Readonly<Record<PatchFile["status"], string>> = {
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  modified: "Modified",
};

/** Stands for no tokens yet as a lazy argument, which compares by reference. */
const NO_TOKENS: TokenLines = [];

/** The mount that loads a file's grammar and tokenizes its shown lines. */
const highlighting = (language: string, code: string) =>
  LoadDiffHighlighting({
    language,
    code: code === "" ? Option.none() : Option.some(code),
  }).pipe(Mount.map((stage) => highlightMessage(language, stage)));

const fileView = (
  h: H,
  shown: ShownFile,
  generation: number,
  selected: boolean,
  tokens: TokenLines
) => {
  const { file } = shown;

  const section = h.section
    // A mount runs only when its element is created: a new patch gives new file elements.
    .key(`${String(generation)}:${file.path}`)
    .id(fileElementId(file.path))
    .ref(fileElementRef(file.path))
    .attr("data-diff-file", file.path)
    .attr("aria-label", file.path)
    .class(
      `overflow-hidden rounded-lg border ${selected ? "border-ring" : "border-border"}`
    );

  const withMount = Option.match(shown.language, {
    onNone: () => section,
    onSome: (name) => section.onMount(highlighting(name, shown.code)),
  });

  const lines = file.binary
    ? [h.p.class("px-3 py-2 text-muted-foreground").children("Binary file")]
    : [
        ...shown.hunks.map((hunk) =>
          hunkView(
            h,
            hunk,
            tokens === NO_TOKENS ? Option.none() : Option.some(tokens)
          )
        ),
        shown.total > shown.shown &&
          h.p
            .class("px-3 py-2 text-muted-foreground")
            .children(
              `${String(shown.total - shown.shown)} more lines not shown`
            ),
      ];

  return withMount.children(
    h.header
      .class(
        "flex items-center gap-2 border-b bg-secondary px-3 py-1.5 text-xs"
      )
      .children(
        h.span.class("min-w-0 truncate font-mono text-foreground").children(
          Option.match(file.oldPath, {
            onNone: () => file.path,
            onSome: (old) => `${old} → ${file.path}`,
          })
        ),
        h.span
          .class("text-muted-foreground")
          .children(STATUS_LABEL[file.status]),
        hasNonZeroStat(file.stat) &&
          h.span
            .class("ml-auto shrink-0")
            .children(diffStatLabel(h, file.stat, "inline"))
      ),
    h.div
      .class("overflow-x-auto bg-card py-1 font-mono text-xs leading-5")
      .children(...lines)
  );
};

const treeRows = (
  h: H,
  nodes: ReadonlyArray<DiffTreeNode>,
  depth: number,
  selected: Option.Option<string>
): ReadonlyArray<Node> =>
  nodes.flatMap((node): ReadonlyArray<Node> => {
    const padding = { paddingLeft: `${String(8 + depth * 14)}px` };

    if (node.kind === "directory") {
      return [
        h.div
          .class(
            "truncate py-1 pr-2 font-mono text-2xs text-muted-foreground/90"
          )
          .style(padding)
          .children(node.name),
        ...treeRows(h, node.children, depth + 1, selected),
      ];
    }

    const isSelected = Option.contains(selected, node.path);

    return [
      h.button
        .attr("type", "button")
        .attr("data-diff-tree-file", node.path)
        .attr("aria-current", isSelected ? "true" : "false")
        .class(
          `flex h-7 w-full items-center gap-2 rounded-md pr-2 text-left font-mono text-xs hover:bg-accent/60 ${isSelected ? "bg-accent text-foreground" : "text-foreground/85"}`
        )
        .style(padding)
        .on("click", DiffPanelMessage.ClickedFile({ path: node.path }))
        .children(
          h.span.class("min-w-0 truncate").children(node.name),
          hasNonZeroStat(node.stat) &&
            h.span
              .class("ml-auto shrink-0 text-3xs")
              .children(diffStatLabel(h, node.stat, "inline"))
        ),
    ];
  });

const treeView = (
  h: H,
  tree: ReadonlyArray<DiffTreeNode>,
  selected: Option.Option<string>
) => h.div.children(...treeRows(h, tree, 0, selected));

/** A file's tokens so far, the same array while they do not change; `NO_TOKENS` before any. */
const tokensOf = (
  shown: ShownFile,
  highlighted: ReadonlyArray<string>
): TokenLines =>
  Option.getOrElse(
    Option.flatMap(
      Option.filter(shown.language, (name) => highlighted.includes(name)),
      (name) => cachedTokensOf(shown.code, name)
    ),
    () => NO_TOKENS
  );

const scopeButton = (
  h: H,
  model: DiffPanelModel,
  scope: DiffScope,
  label: string
) =>
  h.button
    .attr("type", "button")
    .attr("aria-pressed", model.scope === scope ? "true" : "false")
    .class(
      `rounded-md px-2 py-1 text-xs ${model.scope === scope ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`
    )
    .on("click", DiffPanelMessage.ClickedScope({ scope }))
    .children(label);

const loadedBody = (h: H, model: DiffPanelModel, patch: string) => {
  const { files, generation, tree } = parsedPatch(patch);

  if (files.length === 0) {
    return h.p
      .attr("data-testid", "diff-status")
      .class("p-4 text-muted-foreground text-sm")
      .children(
        model.scope === "turn"
          ? "This turn changed no files."
          : "The thread changed no files."
      );
  }

  return h.div.class("flex min-h-0 flex-1 flex-col md:flex-row").children(
    h.nav
      .attr("aria-label", "Changed files")
      .class(
        "max-h-48 shrink-0 overflow-y-auto border-b p-2 md:max-h-none md:w-64 md:border-r md:border-b-0"
      )
      .children(h.lazy(treeView, tree, model.selectedPath)),
    h.div
      .attr("data-testid", "diff-files")
      .class("flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3")
      .children(
        ...files.map((shown) =>
          h.lazy(
            fileView,
            shown,
            generation,
            Option.contains(model.selectedPath, shown.file.path),
            tokensOf(shown, model.highlightedLanguages)
          )
        )
      )
  );
};

const body = (h: H, model: DiffPanelModel) =>
  DiffLoad.match(model.load, {
    Loading: () =>
      h.p
        .attr("data-testid", "diff-status")
        .attr("role", "status")
        .class("p-4 text-muted-foreground text-sm")
        .children("Loading the diff..."),
    Failed: ({ message }) =>
      h.div
        .attr("data-testid", "diff-status")
        .attr("role", "alert")
        .class("flex flex-col items-start gap-2 p-4 text-sm")
        .children(
          h.p.class("text-destructive-foreground").children(message),
          button(
            h,
            {
              ...buttonDefaults<DiffPanelMessage>(),
              variant: "outline",
              size: "xs",
              onClick: Option.some(DiffPanelMessage.ClickedRetry()),
            },
            ["Retry"]
          )
        ),
    Loaded: ({ patch }) => loadedBody(h, model, patch),
  });

/** The open diff panel. */
export const diffPanelView = (h: H, model: DiffPanelModel) =>
  h.aside
    .attr("data-testid", "diff-panel")
    .attr("aria-label", `Diff of turn ${String(model.opened.turn)}`)
    .class(
      "fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l bg-background shadow-lg md:w-[min(64rem,62vw)]"
    )
    .children(
      h.header.class("flex items-center gap-2 border-b px-3 py-2").children(
        h.h2
          .class("font-medium text-sm")
          .children(
            model.scope === "turn"
              ? `Turn ${String(model.opened.turn)}`
              : `Turns 1 to ${String(model.opened.turn)}`
          ),
        h.div
          .class("flex items-center gap-1")
          .children(
            scopeButton(h, model, "turn", "This turn"),
            scopeButton(h, model, "full", "All turns")
          ),
        h.button
          .attr("type", "button")
          .attr("aria-pressed", model.ignoreWhitespace ? "true" : "false")
          .class(
            `ml-auto rounded-md px-2 py-1 text-xs ${model.ignoreWhitespace ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`
          )
          .on("click", DiffPanelMessage.ToggledWhitespace())
          .children("Ignore whitespace"),
        button(
          h,
          {
            ...buttonDefaults<DiffPanelMessage>(),
            variant: "ghost-muted",
            size: "icon-xs",
            ariaLabel: Option.some("Close diff"),
            onClick: Option.some(DiffPanelMessage.ClickedClose()),
          },
          [icon(h, X, "x", "size-3.5")]
        )
      ),
      body(h, model)
    );

/** The deps of the Subscription that tells the panel its props name another opening. */
const openingDeps = (
  props: DiffPanelProps
): ReadonlyArray<Subscription.Dep> => [
  props.threadId,
  props.turn,
  props.scope,
  Option.getOrNull(props.path),
];

/** The key of the Subscription that sends `ChangedOpening` for `props`. */
export const openingSubscriptionKey = (props: DiffPanelProps): string =>
  Subscription.keyOf("diff-panel/opening", openingDeps(props));

/**
 * The diff panel: a turn's or a thread's changes, opened where its props say. It emits `Closed`
 * when the user closes it and `ChangedWhitespace` when they flip the whitespace switch. Nothing of
 * it is restored on Back: the thread page reopens it from its own state.
 */
export const DiffPanelComponent = Html.component({
  name: "DiffPanel",
  props: DiffPanelProps,
  model: DiffPanelModel,
  message: DiffPanelMessage,
  events: DiffPanelEvents,
  restore: false,
}).make({
  init: ($) => {
    const step = initFromProps($.props);

    return $.set(step.model)
      .run(...step.commands)
      .emit(...step.events);
  },
  update: ($, message) => {
    const step = update($.model, message, $.props);

    return $.set(step.model)
      .run(...step.commands)
      .emit(...step.events);
  },
  subscriptions: ({ props }) => [
    Subscription.make("diff-panel/opening", openingDeps(props), () =>
      Stream.make(DiffPanelMessage.ChangedOpening())
    ),
  ],
  view: (h, model) => diffPanelView(h, model),
});
