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

export const MAX_RENDERED_LINES = 2000;

export const MAX_TOTAL_LINES = 4000;

const BASENAMES: ReadonlyMap<string, string> = new Map([
  ["dockerfile", "dockerfile"],
  ["makefile", "bash"],
]);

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

interface ShownHunk {
  readonly hunk: PatchHunk;
  readonly lines: ReadonlyArray<PatchLine>;
  readonly codeStart: number;
}

interface ShownFile {
  readonly file: PatchFile;
  readonly language: Option.Option<string>;
  readonly hunks: ReadonlyArray<ShownHunk>;
  readonly code: string;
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

interface ParsedPatch {
  readonly patch: string;
  readonly generation: number;
  readonly files: ReadonlyArray<ShownFile>;
  readonly tree: ReadonlyArray<DiffTreeNode>;
}

const parsed = new Map<"last", ParsedPatch>();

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

const NO_TOKENS: TokenLines = [];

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

const openingDeps = (
  props: DiffPanelProps
): ReadonlyArray<Subscription.Dep> => [
  props.threadId,
  props.turn,
  props.scope,
  Option.getOrNull(props.path),
];

export const openingSubscriptionKey = (props: DiffPanelProps): string =>
  Subscription.keyOf("diff-panel/opening", openingDeps(props));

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
