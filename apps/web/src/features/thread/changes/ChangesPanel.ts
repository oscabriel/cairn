import { CheckpointTurn } from "@cairn/domain/aggregates/Checkpoint";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import { Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FOCUS_RING,
  FOCUS_RING_INSET,
  MEASURED,
  TOUCH_INPUT_TEXT,
  TYPE,
} from "../../../kit/Classes.ts";
import { Icon } from "../../../kit/Icons.ts";
import { CairnUi } from "../../../queries/CairnUi.ts";
import { ChangesQuery } from "../../../queries/ChangesQueries.ts";
import { ChangesRange, exactRange } from "../../../queries/ChangesWire.ts";
import type {
  ChangedEntry,
  ChangesSummary,
  CheckpointMark,
  DiffRange,
} from "../../../queries/ChangesWire.ts";
import { toolbarButton } from "../ChatMarkdown.ts";
import { diffTreeOf, diffTreeRows, statOf, totalStatOf } from "./DiffTree.ts";
import type { DiffStat, DiffTreeNode } from "./DiffTree.ts";
import { changesFailureText, DiffView } from "./DiffView.ts";

export const ChangesScope = UiSchema.TaggedEnum({
  LastRun: {},
  Run: { turn: CheckpointTurn },
  Thread: {},
  Uncommitted: {},
});

export type ChangesScope = typeof ChangesScope.Type;

export const ChangesPanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export type ChangesPanelProps = typeof ChangesPanelProps.Type;

export const ChangesPanelModel = Schema.Struct({
  scope: ChangesScope,
  ignoreWhitespace: Schema.Boolean,
  opened: Schema.Array(Schema.String),
  closed: Schema.Array(Schema.String),
  revealed: Schema.Array(Schema.String),
  collapsedFolders: Schema.Array(Schema.String),
  treeHidden: Schema.Boolean,
  focus: Schema.Option(Schema.String),
  focusCount: Schema.Int,
});

export type ChangesPanelModel = typeof ChangesPanelModel.Type;

export const ChangesPanelMessage = UiSchema.TaggedEnum({
  PickedScope: { value: Schema.String },
  ToggledWhitespace: {},
  ClickedRefresh: {},
  SawCheckpoint: { turn: CheckpointTurn },
  ToggledFile: { path: Schema.String },
  ClickedTreeFile: { path: Schema.String },
  ToggledFolder: { path: Schema.String },
  ToggledTree: {},
  RevealedGenerated: { path: Schema.String },
});

export type ChangesPanelMessage = typeof ChangesPanelMessage.Type;

export const AUTO_OPEN_FILES = 3;

export const scopeValue = (scope: ChangesScope): string =>
  ChangesScope.match(scope, {
    LastRun: () => "last",
    Run: ({ turn }) => `run:${String(turn)}`,
    Thread: () => "thread",
    Uncommitted: () => "uncommitted",
  });

const decodeTurn = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(Schema.decodeTo(CheckpointTurn))
);

export const scopeOfValue = (value: string): Option.Option<ChangesScope> => {
  if (value === "last") {
    return Option.some(ChangesScope.LastRun());
  }

  if (value === "thread") {
    return Option.some(ChangesScope.Thread());
  }

  if (value === "uncommitted") {
    return Option.some(ChangesScope.Uncommitted());
  }

  return value.startsWith("run:")
    ? Option.map(decodeTurn(value.slice("run:".length)), (turn) =>
        ChangesScope.Run({ turn })
      )
    : Option.none();
};

export const rangeOfScope = (
  scope: ChangesScope,
  ignoreWhitespace: boolean
): ChangesRange =>
  ChangesScope.match(scope, {
    LastRun: () => ({ from: Option.none(), to: "latest", ignoreWhitespace }),
    Run: ({ turn }) => ({
      from: Option.none(),
      to: String(turn),
      ignoreWhitespace,
    }),
    Thread: () => ({
      from: Option.some("base"),
      to: "latest",
      ignoreWhitespace,
    }),
    Uncommitted: () => ({
      from: Option.some("latest"),
      to: "worktree",
      ignoreWhitespace,
    }),
  });

const summaryArgs = (props: ChangesPanelProps, model: ChangesPanelModel) => ({
  brainId: props.brainId,
  threadId: props.threadId,
  range: rangeOfScope(model.scope, model.ignoreWhitespace),
});

export const RefreshChanges = Command.make(
  "RefreshChanges",
  { args: { brainId: BrainId, threadId: ThreadId, range: ChangesRange } },
  (args) => ChangesQuery.invalidate(args).pipe(Effect.as(Component.noop))
);

const ChangesPanelDef = Html.component({
  name: "ChangesPanel",
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  message: ChangesPanelMessage,
  queries: {
    summary: {
      query: ChangesQuery,
      args: ({ model, props }) => summaryArgs(props, model),
    },
    checkpoints: {
      query: CairnUi.ChangedFilesView,
      args: ({ props }) => ({ key: props.threadId }),
      onChange: (result) =>
        Option.getOrUndefined(
          Option.map(latestCheckpointOf(result), (turn) =>
            ChangesPanelMessage.SawCheckpoint({ turn })
          )
        ),
    },
  },
});

export const RevealChangedFile = Mount.make(
  "RevealChangedFile",
  { args: { path: Schema.String, count: Schema.Int } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ path }) =>
      Effect.sync(() => {
        globalThis.requestAnimationFrame(() => {
          [...node.querySelectorAll<HTMLElement>("[data-changed-file]")]
            .find((section) => section.dataset.changedFile === path)
            ?.scrollIntoView({ block: "start" });
        });
      })
    ).pipe(Effect.as(Component.noop))
);

const toggledIn = (paths: ReadonlyArray<string>, path: string) =>
  paths.includes(path)
    ? paths.filter((held) => held !== path)
    : [...paths, path];

const without = (paths: ReadonlyArray<string>, path: string) =>
  paths.filter((held) => held !== path);

const filesInOrder = (
  nodes: ReadonlyArray<DiffTreeNode>
): ReadonlyArray<ChangedEntry> =>
  nodes.flatMap((node) =>
    node._tag === "Folder" ? filesInOrder(node.children) : [node.entry]
  );

export const openByDefault = (
  files: ReadonlyArray<ChangedEntry>
): ReadonlySet<string> =>
  new Set(
    files
      .filter((file) => file.kind === "text")
      .slice(0, AUTO_OPEN_FILES)
      .map((file) => file.path)
  );

const isOpen = (
  model: ChangesPanelModel,
  defaults: ReadonlySet<string>,
  path: string
): boolean =>
  model.opened.includes(path) ||
  (defaults.has(path) && !model.closed.includes(path));

const withFileOpen = (
  model: ChangesPanelModel,
  path: string,
  open: boolean
): ChangesPanelModel => ({
  ...model,
  opened: open
    ? [...without(model.opened, path), path]
    : without(model.opened, path),
  closed: open
    ? without(model.closed, path)
    : [...without(model.closed, path), path],
});

const freshScope = (
  model: ChangesPanelModel,
  scope: ChangesScope
): ChangesPanelModel => ({
  ...model,
  scope,
  opened: [],
  closed: [],
  revealed: [],
  focus: Option.none(),
});

const summaryOf = (
  result: AsyncResult.AsyncResult<ChangesSummary, unknown>
): Option.Option<ChangesSummary> =>
  AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none();

const latestCheckpointOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ChangedFiles> },
    unknown
  >
): Option.Option<CheckpointTurn> =>
  AsyncResult.isSuccess(result)
    ? Option.flatMap(result.value.state, ({ turns }) =>
        Option.fromUndefinedOr(turns.at(-1)?.turn)
      )
    : Option.none();

const summaryBehind = (
  summary: Option.Option<ChangesSummary>,
  turn: CheckpointTurn
): boolean =>
  Option.exists(
    summary,
    ({ checkpoints }) => checkpoints.at(-1)?.turn !== turn
  );

const filesOf = (summary: Option.Option<ChangesSummary>) =>
  Option.match(summary, {
    onNone: () => [],
    onSome: (shown) => filesInOrder(diffTreeOf(shown.files)),
  });

type H = Html.H<ChangesPanelMessage>;

const statView = (h: H, stat: DiffStat) =>
  h.span
    .attr("data-slot", "diff-stat")
    .class("flex shrink-0 gap-1.5", MEASURED, TYPE.micro)
    .children(
      h.span.class("text-diff-added").children(`+${String(stat.added)}`),
      h.span.class("text-diff-removed").children(`−${String(stat.removed)}`)
    );

const entryStat = (h: H, entry: ChangedEntry) =>
  entry.kind === "binary"
    ? h.span.class("shrink-0 text-ink-3", TYPE.micro).children("binary")
    : statView(h, statOf(entry));

const runLabel = (mark: CheckpointMark): string =>
  mark.captured
    ? `Run ${String(mark.turn)}, ${String(mark.files)} ${mark.files === 1 ? "file" : "files"}`
    : `Run ${String(mark.turn)}, not captured`;

const PICKER = classNames(
  "h-8 min-w-0 flex-1 rounded-(--radius-medium) bg-select-2 px-2 text-ink-1 hover:bg-select-3",
  TYPE.ui,
  FOCUS_RING,
  TOUCH_INPUT_TEXT
);

const scopePicker = (
  h: H,
  model: ChangesPanelModel,
  marks: ReadonlyArray<CheckpointMark>
) => {
  const chosen = scopeValue(model.scope);
  const option = (value: string, label: string, disabled = false) =>
    h.option
      .key(value)
      .attr("value", value)
      .selected(value === chosen)
      .disabled(disabled)
      .children(label);
  const runs = marks.filter((mark) => mark.turn > 0).toReversed();
  const picked =
    model.scope._tag === "Run"
      ? Option.some(model.scope.turn)
      : Option.none<number>();

  return h.select
    .attrs({ "aria-label": "Changes to show", name: "changes-scope" })
    .class(PICKER)
    .value(chosen)
    .on("change", ({ value }) => ChangesPanelMessage.PickedScope({ value }))
    .children(
      option("last", "Last run"),
      option("thread", "Whole thread"),
      option("uncommitted", "Uncommitted"),
      (runs.length > 0 || Option.isSome(picked)) &&
        h.optgroup.attr("label", "Runs").children(
          Option.isSome(picked) &&
            !runs.some((mark) => mark.turn === picked.value) &&
            option(chosen, `Run ${String(picked.value)}`),
          runs.map((mark) =>
            option(`run:${String(mark.turn)}`, runLabel(mark), !mark.captured)
          )
        )
    );
};

const toolbar = (
  h: H,
  model: ChangesPanelModel,
  marks: ReadonlyArray<CheckpointMark>
) =>
  h.div
    .attrs({ role: "toolbar", "aria-label": "Changes options" })
    .class(
      "flex shrink-0 items-center gap-(--space-1) border-b border-stroke-1 px-(--space-3) py-(--space-2)"
    )
    .children(
      scopePicker(h, model, marks),
      toolbarButton(
        h,
        "Ignore whitespace",
        model.ignoreWhitespace ? "SquareCheck" : "Square",
        ChangesPanelMessage.ToggledWhitespace(),
        Option.some(model.ignoreWhitespace),
        Option.some("Whitespace")
      ),
      toolbarButton(
        h,
        "Refresh the changes",
        "RefreshCw",
        ChangesPanelMessage.ClickedRefresh(),
        Option.none(),
        Option.none()
      )
    );

const captionOf = (range: DiffRange): string => {
  if (range.to._tag === "WorkingTree") {
    return range.from === 0
      ? "Changes in the folder since the thread launched, not yet in a checkpoint."
      : `Changes in the folder since run ${String(range.from)} ended, not yet in a checkpoint.`;
  }

  const to = range.to.turn;

  if (range.from === to) {
    return to === 0
      ? "The checkpoint taken when the thread launched."
      : `Run ${String(to)} has nothing earlier to compare with.`;
  }

  if (range.from === 0 && to - range.from > 1) {
    return `Changes in the folder from the launch to the end of run ${String(to)}.`;
  }

  return to - range.from === 1
    ? `Changes in the folder during run ${String(to)}.`
    : `Changes in the folder from run ${String(range.from)} to the end of run ${String(to)}.`;
};

const notice = (h: H, text: string, role: "status" | "alert") =>
  h.p
    .attrs({ role, "data-slot": "changes-notice" })
    .class(
      "px-(--space-4) py-(--space-3)",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.ui
    )
    .children(text);

const treeRow = (
  h: H,
  model: ChangesPanelModel,
  node: DiffTreeNode,
  depth: number
) => {
  const indent = {
    "padding-inline-start": `${String(0.75 + depth * 0.875)}rem`,
  };
  const row = classNames(
    "flex w-full cursor-pointer items-center gap-(--space-1-5) py-1 pe-(--space-3) text-start hover:bg-select-1",
    TYPE.small,
    FOCUS_RING_INSET
  );

  if (node._tag === "Folder") {
    const collapsed = model.collapsedFolders.includes(node.path);

    return h.li.key(`d:${node.path}`).children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": collapsed ? "false" : "true",
          title: node.path,
        })
        .style(indent)
        .class(row, "text-ink-2")
        .on("click", ChangesPanelMessage.ToggledFolder({ path: node.path }))
        .children(
          Icon(h, collapsed ? "ChevronRight" : "ChevronDown", "small"),
          Icon(h, collapsed ? "Folder" : "FolderOpen", "small"),
          h.span
            .class("min-w-0 flex-1 truncate font-(family-name:--font-code)")
            .children(node.name),
          statView(h, node.stat)
        )
    );
  }

  return h.li.key(`f:${node.path}`).children(
    h.button
      .attrs({
        type: "button",
        title: node.path,
        "aria-label": `Show the changes to ${node.path}`,
        "data-slot": "changes-tree-file",
      })
      .style(indent)
      .class(row, "text-ink-1")
      .on("click", ChangesPanelMessage.ClickedTreeFile({ path: node.path }))
      .children(
        h.span.class("size-3.5 shrink-0"),
        h.span.class("shrink-0 text-ink-3").children(Icon(h, "File", "small")),
        h.span
          .class("min-w-0 flex-1 truncate font-(family-name:--font-code)")
          .children(node.name),
        entryStat(h, node.entry)
      )
  );
};

const treeView = (
  h: H,
  model: ChangesPanelModel,
  nodes: ReadonlyArray<DiffTreeNode>,
  files: ReadonlyArray<ChangedEntry>
) =>
  h.section
    .attrs({ "aria-label": "Changed files", "data-slot": "changes-tree" })
    .class("border-b border-stroke-1")
    .children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": model.treeHidden ? "false" : "true",
        })
        .class(
          classNames(
            "flex w-full cursor-pointer items-center gap-(--space-1-5) px-(--space-3) py-(--space-2) text-start text-ink-2 hover:bg-select-1",
            TYPE.small,
            FOCUS_RING_INSET
          )
        )
        .on("click", ChangesPanelMessage.ToggledTree())
        .children(
          Icon(h, model.treeHidden ? "ChevronRight" : "ChevronDown", "small"),
          h.span
            .class("flex-1")
            .children(
              `${String(files.length)} ${files.length === 1 ? "file" : "files"} changed`
            ),
          statView(h, totalStatOf(files))
        ),
      !model.treeHidden &&
        h.ul
          .class("pb-(--space-2)")
          .children(
            diffTreeRows(nodes, new Set(model.collapsedFolders)).map(
              ({ depth, node }) => treeRow(h, model, node, depth)
            )
          )
    );

const splitPath = (path: string) => {
  const slash = path.lastIndexOf("/");

  return slash === -1
    ? { dir: "", name: path }
    : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
};

const fileBody = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  range: DiffRange,
  entry: ChangedEntry
) => {
  if (entry.kind === "binary") {
    return notice(
      h,
      "This is a binary file, so its diff is not shown.",
      "status"
    );
  }

  if (entry.kind === "generated" && !model.revealed.includes(entry.path)) {
    return h.div
      .class(
        "flex flex-wrap items-center gap-(--space-2) px-(--space-3) py-(--space-2)"
      )
      .children(
        h.p
          .class("text-ink-3", TYPE.small)
          .children("This looks like a generated file, so its diff is folded."),
        h.button
          .attrs({ type: "button" })
          .class(
            classNames(
              "cursor-pointer rounded-(--radius-small) px-1.5 py-0.5 text-ink-2 underline hover:text-ink-1",
              TYPE.small,
              FOCUS_RING
            )
          )
          .on(
            "click",
            ChangesPanelMessage.RevealedGenerated({ path: entry.path })
          )
          .children("Show the diff")
      );
  }

  return DiffView(h, {
    key: `${entry.path}:${JSON.stringify(range)}:${String(model.ignoreWhitespace)}`,
    props: {
      brainId: props.brainId,
      threadId: props.threadId,
      range: exactRange(range, model.ignoreWhitespace),
      path: entry.path,
    },
  });
};

const fileSection = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  range: DiffRange,
  entry: ChangedEntry,
  open: boolean
) => {
  const { dir, name } = splitPath(entry.path);

  return h.section
    .key(entry.path)
    .attrs({
      "data-changed-file": entry.path,
      "aria-label": entry.path,
    })
    .class("scroll-mt-2 border-b border-stroke-1")
    .children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": open ? "true" : "false",
          title: entry.path,
          "data-slot": "changes-file-header",
        })
        .class(
          classNames(
            "sticky top-0 z-(--layer-raised) flex w-full cursor-pointer items-center gap-(--space-1-5) bg-surface-raised px-(--space-3) py-(--space-2) text-start hover:bg-select-1",
            TYPE.small,
            FOCUS_RING_INSET
          )
        )
        .on("click", ChangesPanelMessage.ToggledFile({ path: entry.path }))
        .children(
          h.span
            .class("shrink-0 text-ink-3")
            .children(Icon(h, open ? "ChevronDown" : "ChevronRight", "small")),
          h.span
            .class("min-w-0 flex-1 truncate font-(family-name:--font-code)")
            .children(
              h.span.class("text-ink-3").children(dir),
              h.span.class("text-ink-1").children(name)
            ),
          entry.kind === "generated" &&
            h.span
              .class("shrink-0 text-ink-3", TYPE.micro)
              .children("generated"),
          entryStat(h, entry)
        ),
      open && fileBody(h, props, model, range, entry)
    );
};

const summaryView = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  summary: ChangesSummary
) => {
  if (Option.isNone(summary.range)) {
    return notice(
      h,
      "No checkpoint yet. One is taken when the thread launches in a git folder and at the end of each run.",
      "status"
    );
  }

  const range = summary.range.value;
  const nodes = diffTreeOf(summary.files);
  const files = filesInOrder(nodes);
  const defaults = openByDefault(files);

  return h.div.class("flex flex-col").children(
    h.p
      .attr("data-slot", "changes-caption")
      .class(
        "px-(--space-3) pt-(--space-3) pb-(--space-2) text-ink-3",
        TYPE.small
      )
      .children(captionOf(range)),
    files.length === 0
      ? notice(h, "No file changed in this range.", "status")
      : [
          treeView(h, model, nodes, files),
          h.div
            .attr("data-slot", "changes-files")
            .onMount(
              RevealChangedFile({
                path: Option.getOrElse(model.focus, () => ""),
                count: model.focusCount,
              })
            )
            .children(
              files.map((entry) =>
                fileSection(
                  h,
                  props,
                  model,
                  range,
                  entry,
                  isOpen(model, defaults, entry.path)
                )
              )
            ),
        ],
    summary.omittedFiles > 0 &&
      notice(
        h,
        `${String(summary.omittedFiles)} more ${summary.omittedFiles === 1 ? "file" : "files"} changed and are not listed.`,
        "status"
      )
  );
};

export const ChangesPanelNoDeps = ChangesPanelDef.make({
  init: () => ({
    scope: ChangesScope.LastRun(),
    ignoreWhitespace: false,
    opened: [],
    closed: [],
    revealed: [],
    collapsedFolders: [],
    treeHidden: false,
    focus: Option.none(),
    focusCount: 0,
  }),
  update: {
    PickedScope: ($, { value }) =>
      Option.match(scopeOfValue(value), {
        onNone: () => $.model,
        onSome: (scope) => $.set(freshScope($.model, scope)),
      }),
    ToggledWhitespace: ($) =>
      $.evolve({ ignoreWhitespace: !$.model.ignoreWhitespace }),
    ClickedRefresh: ($) =>
      $.run(RefreshChanges.make(summaryArgs($.props, $.model))),
    SawCheckpoint: ($, { turn }) =>
      summaryBehind(summaryOf($.queries.summary), turn)
        ? $.run(RefreshChanges.make(summaryArgs($.props, $.model)))
        : $.model,
    ToggledFile: ($, { path }) => {
      const defaults = openByDefault(filesOf(summaryOf($.queries.summary)));

      return $.set(
        withFileOpen($.model, path, !isOpen($.model, defaults, path))
      );
    },
    ClickedTreeFile: ($, { path }) =>
      $.set({
        ...withFileOpen($.model, path, true),
        focus: Option.some(path),
        focusCount: $.model.focusCount + 1,
      }),
    ToggledFolder: ($, { path }) =>
      $.evolve({ collapsedFolders: (paths) => toggledIn(paths, path) }),
    ToggledTree: ($) => $.evolve({ treeHidden: !$.model.treeHidden }),
    RevealedGenerated: ($, { path }) =>
      $.evolve({ revealed: (paths) => [...paths, path] }),
  },
  view: (h, model) => {
    const { props } = h;
    const { summary } = h.queries;
    const marks = Option.match(summaryOf(summary), {
      onNone: () => [],
      onSome: (shown) => shown.checkpoints,
    });

    return h.section
      .attrs({ "data-slot": "changes-panel", "aria-label": "Changes" })
      .class("flex min-h-0 flex-1 flex-col")
      .children(
        toolbar(h, model, marks),
        h.div
          .attr("data-slot", "changes-body")
          .class("min-h-0 flex-1 overflow-y-auto")
          .children(
            AsyncResult.matchWithError(summary, {
              onInitial: () => notice(h, "Loading the changes", "status"),
              onError: (failure) =>
                notice(h, changesFailureText(failure), "alert"),
              onDefect: () =>
                notice(h, "The changes could not be loaded.", "alert"),
              onSuccess: ({ value }) => summaryView(h, props, model, value),
            })
          )
      );
  },
});
