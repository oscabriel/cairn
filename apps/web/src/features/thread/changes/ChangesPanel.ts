import { CheckpointTurn } from "@cairn/domain/aggregates/Checkpoint";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import { Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { DiffLayout } from "../../../domain/ClientSettings.ts";
import { buttonClass } from "../../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  FOCUS_RING_INSET,
  MEASURED,
  TOUCH_INPUT_TEXT,
  TYPE,
} from "../../../kit/Classes.ts";
import { Icon } from "../../../kit/Icons.ts";
import type { BrainCallFailed } from "../../../queries/BrainCommands.ts";
import { CairnUi } from "../../../queries/CairnUi.ts";
import { ChangesQuery } from "../../../queries/ChangesQueries.ts";
import { ChangesRange, exactRange } from "../../../queries/ChangesWire.ts";
import type {
  ChangedEntry,
  ChangesSummary,
  CheckpointMark,
  DiffRange,
} from "../../../queries/ChangesWire.ts";
import { CommitsQuery, ReviewQuery } from "../../../queries/ReviewQueries.ts";
import {
  CommitSha,
  pinnedRange,
  ReviewRange,
} from "../../../queries/ReviewWire.ts";
import type {
  CommitList,
  ReviewShown,
  ReviewSummary,
  ReviewUnavailable,
} from "../../../queries/ReviewWire.ts";
import { timeText } from "../../Describe.ts";
import { toolbarButton } from "../ChatMarkdown.ts";
import { ChangesFocus } from "../PanelRequests.ts";
import {
  ChangesRoom,
  DiffLayoutSetting,
  shownLayout,
} from "./ChangesLayout.ts";
import { CommentDraft, commentId, DiffComment } from "./DiffComments.ts";
import { diffTreeOf, diffTreeRows, statOf, totalStatOf } from "./DiffTree.ts";
import type { DiffStat, DiffTreeNode } from "./DiffTree.ts";
import { changesFailureText, DiffView } from "./DiffView.ts";
import type { PatchSource } from "./DiffView.ts";
import {
  ChangeReviewComments,
  ReviewChange,
  ReviewComments,
} from "./ReviewComments.ts";

export const ChangesScope = UiSchema.TaggedEnum({
  LastRun: {},
  Run: { turn: CheckpointTurn },
  Thread: {},
  Uncommitted: {},
  Branch: {},
  Commits: {},
  Commit: { sha: CommitSha },
});

export type ChangesScope = typeof ChangesScope.Type;

export const ChangesPanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  focus: Schema.Option(ChangesFocus),
  hasComposer: Schema.Boolean,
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
  layout: DiffLayout,
  roomy: Schema.Boolean,
  seenRun: Schema.Option(CheckpointTurn),
  comments: Schema.Array(DiffComment),
});

export type ChangesPanelModel = typeof ChangesPanelModel.Type;

export const ChangesPanelMessage = UiSchema.TaggedEnum({
  PickedScope: { value: Schema.String },
  Focused: { scope: Schema.String, path: Schema.Option(Schema.String) },
  ToggledWhitespace: {},
  ClickedRefresh: {},
  SawCheckpoint: { turn: CheckpointTurn },
  ToggledFile: { path: Schema.String },
  ClickedTreeFile: { path: Schema.String },
  ToggledFolder: { path: Schema.String },
  ToggledTree: {},
  RevealedGenerated: { path: Schema.String },
  ChangedLayout: { layout: DiffLayout },
  MeasuredRoom: { roomy: Schema.Boolean },
  Commented: {
    path: Schema.String,
    listing: Schema.String,
    draft: CommentDraft,
  },
  RemovedComment: { id: Schema.String },
  ClickedSendComments: {},
  GotComments: { comments: Schema.Array(DiffComment) },
});

export type ChangesPanelMessage = typeof ChangesPanelMessage.Type;

export const AUTO_OPEN_FILES = 3;

export const scopeValue = (scope: ChangesScope): string =>
  ChangesScope.match(scope, {
    LastRun: () => "last",
    Run: ({ turn }) => `run:${String(turn)}`,
    Thread: () => "thread",
    Uncommitted: () => "uncommitted",
    Branch: () => "branch",
    Commits: () => "commits",
    Commit: ({ sha }) => `commit:${sha}`,
  });

const decodeTurn = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(Schema.decodeTo(CheckpointTurn))
);

const decodeSha = Schema.decodeOption(CommitSha);

const COMMIT_PREFIX = "commit:";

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

  if (value === "branch") {
    return Option.some(ChangesScope.Branch());
  }

  if (value === "commits") {
    return Option.some(ChangesScope.Commits());
  }

  if (value.startsWith(COMMIT_PREFIX)) {
    return Option.map(decodeSha(value.slice(COMMIT_PREFIX.length)), (sha) =>
      ChangesScope.Commit({ sha })
    );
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
): Option.Option<ChangesRange> =>
  ChangesScope.match(scope, {
    LastRun: () =>
      Option.some({ from: Option.none(), to: "latest", ignoreWhitespace }),
    Run: ({ turn }) =>
      Option.some({
        from: Option.none(),
        to: String(turn),
        ignoreWhitespace,
      }),
    Thread: () =>
      Option.some({
        from: Option.some("base"),
        to: "latest",
        ignoreWhitespace,
      }),
    Uncommitted: () =>
      Option.some({
        from: Option.some("latest"),
        to: "worktree",
        ignoreWhitespace,
      }),
    Branch: () => Option.none(),
    Commits: () => Option.none(),
    Commit: () => Option.none(),
  });

export const reviewRangeOfScope = (
  scope: ChangesScope,
  ignoreWhitespace: boolean
): Option.Option<ReviewRange> => {
  if (scope._tag === "Branch") {
    return Option.some({
      target: { _tag: "Branch", pins: Option.none() },
      ignoreWhitespace,
    });
  }

  return scope._tag === "Commit"
    ? Option.some({
        target: { _tag: "Commit", sha: scope.sha },
        ignoreWhitespace,
      })
    : Option.none();
};

const summaryArgs = (props: ChangesPanelProps, model: ChangesPanelModel) =>
  Option.map(rangeOfScope(model.scope, model.ignoreWhitespace), (range) => ({
    brainId: props.brainId,
    threadId: props.threadId,
    range,
  }));

const reviewArgs = (props: ChangesPanelProps, model: ChangesPanelModel) =>
  Option.map(
    reviewRangeOfScope(model.scope, model.ignoreWhitespace),
    (range) => ({ brainId: props.brainId, threadId: props.threadId, range })
  );

const commitsArgs = (props: ChangesPanelProps, model: ChangesPanelModel) =>
  model.scope._tag === "Commits"
    ? Option.some({ brainId: props.brainId, threadId: props.threadId })
    : Option.none();

export const RefreshChanges = Command.make(
  "RefreshChanges",
  { args: { brainId: BrainId, threadId: ThreadId, range: ChangesRange } },
  (args) => ChangesQuery.invalidate(args).pipe(Effect.as(Component.noop))
);

export const RefreshReview = Command.make(
  "RefreshReview",
  { args: { brainId: BrainId, threadId: ThreadId, range: ReviewRange } },
  (args) => ReviewQuery.invalidate(args).pipe(Effect.as(Component.noop))
);

export const RefreshCommits = Command.make(
  "RefreshCommits",
  { args: { brainId: BrainId, threadId: ThreadId } },
  (args) => CommitsQuery.invalidate(args).pipe(Effect.as(Component.noop))
);

const refreshOf = (props: ChangesPanelProps, model: ChangesPanelModel) => [
  ...Option.toArray(
    Option.map(summaryArgs(props, model), (args) => RefreshChanges.make(args))
  ),
  ...Option.toArray(
    Option.map(reviewArgs(props, model), (args) => RefreshReview.make(args))
  ),
  ...Option.toArray(
    Option.map(commitsArgs(props, model), (args) => RefreshCommits.make(args))
  ),
];

const diffLayoutChanges = Subscription.make(
  "diff-layout",
  Stream.unwrap(
    Effect.gen(function* () {
      const setting = yield* DiffLayoutSetting;

      return setting.pipe(
        Stream.map((layout) => ChangesPanelMessage.ChangedLayout({ layout }))
      );
    })
  )
);

const reviewComments = (threadId: ThreadId) =>
  Subscription.make("review-comments", threadId, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const review = yield* ReviewComments;

        return review.comments(ThreadId.make(held));
      })
    ).pipe(
      Stream.map((comments) => ChangesPanelMessage.GotComments({ comments }))
    )
  );

const focusRequests = (focus: Option.Option<ChangesFocus>) =>
  Option.match(focus, {
    onNone: () => [],
    onSome: ({ path, request, scope }) => [
      Subscription.make(
        "changes-focus",
        [request, scope, Option.getOrElse(path, () => "")],
        () => Stream.make(ChangesPanelMessage.Focused({ scope, path }))
      ),
    ],
  });

const ChangesPanelDef = Html.component({
  name: "ChangesPanel",
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  message: ChangesPanelMessage,
  queries: {
    summary: {
      query: ChangesQuery,
      args: ({ model, props }) =>
        Option.getOrUndefined(summaryArgs(props, model)),
    },
    review: {
      query: ReviewQuery,
      args: ({ model, props }) =>
        Option.getOrUndefined(reviewArgs(props, model)),
    },
    commits: {
      query: CommitsQuery,
      args: ({ model, props }) =>
        Option.getOrUndefined(commitsArgs(props, model)),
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

const reviewOf = (
  result: AsyncResult.AsyncResult<ReviewSummary, unknown>
): Option.Option<ReviewSummary> =>
  AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none();

const marksOfView = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ChangedFiles> },
    unknown
  >
): ReadonlyArray<CheckpointMark> =>
  AsyncResult.isSuccess(result)
    ? Option.match(result.value.state, {
        onNone: () => [],
        onSome: ({ turns }) =>
          turns.map((line) => ({
            turn: line.turn,
            at: line.at,
            captured: line.capture._tag === "Captured",
            files:
              line.capture._tag === "Captured"
                ? line.capture.files.length + line.capture.omittedFiles
                : 0,
          })),
      })
    : [];

const summaryBehind = (
  summary: Option.Option<ChangesSummary>,
  turn: CheckpointTurn
): boolean =>
  Option.exists(
    summary,
    ({ checkpoints }) => checkpoints.at(-1)?.turn !== turn
  );

const listedOf = (
  summary: Option.Option<ChangesSummary>,
  review: Option.Option<ReviewSummary>
): ReadonlyArray<ChangedEntry> =>
  Option.match(summary, {
    onSome: (shown) => shown.files,
    onNone: () =>
      Option.match(review, {
        onNone: () => [],
        onSome: (shown) => (shown._tag === "Shown" ? shown.files : []),
      }),
  });

const filesOf = (
  summary: Option.Option<ChangesSummary>,
  review: Option.Option<ReviewSummary>
) => filesInOrder(diffTreeOf(listedOf(summary, review)));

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

const SHORT_SHA = 7;

export const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA);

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
      option("branch", "Branch"),
      option("commits", "Commits"),
      model.scope._tag === "Commit" &&
        option(chosen, `Commit ${shortSha(model.scope.sha)}`),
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

interface Listing {
  readonly source: PatchSource;
  readonly key: string;
}

const checkpointListing = (
  range: DiffRange,
  ignoreWhitespace: boolean
): Listing => ({
  source: {
    _tag: "Checkpoints",
    range: exactRange(range, ignoreWhitespace),
  },
  key: `${JSON.stringify(range)}:${String(ignoreWhitespace)}`,
});

const reviewListing = (
  shown: ReviewShown,
  ignoreWhitespace: boolean
): Listing => ({
  source: {
    _tag: "Review",
    range: pinnedRange(shown.source, ignoreWhitespace),
  },
  key: `${JSON.stringify(shown.source)}:${String(ignoreWhitespace)}`,
});

const fileBody = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  listing: Listing,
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
    key: `${entry.path}:${listing.key}`,
    props: {
      brainId: props.brainId,
      threadId: props.threadId,
      source: listing.source,
      path: entry.path,
      layout: shownLayout(model.layout, model.roomy),
      commentable: props.hasComposer,
      comments: model.comments.filter(
        (comment) =>
          comment.path === entry.path && comment.listing === listing.key
      ),
    },
    onEmit: {
      Commented: ({ draft }) =>
        ChangesPanelMessage.Commented({
          path: entry.path,
          listing: listing.key,
          draft,
        }),
      Removed: ({ id }) => ChangesPanelMessage.RemovedComment({ id }),
    },
  });
};

const fileSection = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  listing: Listing,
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
      open && fileBody(h, props, model, listing, entry)
    );
};

const caption = (h: H, text: string) =>
  h.p
    .attr("data-slot", "changes-caption")
    .class(
      "px-(--space-3) pt-(--space-3) pb-(--space-2) text-ink-3",
      TYPE.small
    )
    .children(text);

const layoutNote = (h: H, model: ChangesPanelModel) =>
  model.layout === "split" &&
  !model.roomy &&
  h.p
    .attr("data-slot", "changes-layout-note")
    .class("px-(--space-3) pb-(--space-2) text-ink-3", TYPE.micro)
    .children("Split diffs need a wider panel, so these are unified.");

const filesView = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  listing: Listing,
  listed: ReadonlyArray<ChangedEntry>,
  omittedFiles: number,
  empty: string
) => {
  const nodes = diffTreeOf(listed);
  const files = filesInOrder(nodes);
  const defaults = openByDefault(files);

  return [
    ...(files.length === 0
      ? [notice(h, empty, "status")]
      : [
          layoutNote(h, model),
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
                  listing,
                  entry,
                  isOpen(model, defaults, entry.path)
                )
              )
            ),
        ]),
    omittedFiles > 0 &&
      notice(
        h,
        `${String(omittedFiles)} more ${omittedFiles === 1 ? "file" : "files"} changed and are not listed.`,
        "status"
      ),
  ];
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

  return h.div
    .class("flex flex-col")
    .children(
      caption(h, captionOf(range)),
      filesView(
        h,
        props,
        model,
        checkpointListing(range, model.ignoreWhitespace),
        summary.files,
        summary.omittedFiles,
        "No file changed in this range."
      )
    );
};

export const unavailableText = (unavailable: ReviewUnavailable): string => {
  const branch = Option.getOrElse(unavailable.branch, () => "This branch");
  const base = Option.getOrElse(unavailable.base, () => "its base");
  const words: Readonly<Record<ReviewUnavailable["reason"], () => string>> = {
    no_commit: () =>
      "This folder's repository has no commit yet, so there is no branch or commit to show. Uncommitted shows what the folder holds.",
    detached: () =>
      "HEAD is detached, so there is no branch to compare with a base, and no branch commits to list.",
    no_base: () =>
      Option.match(unavailable.base, {
        onNone: () =>
          `${branch} has no base branch to compare with: neither origin's default branch, main, master nor trunk is in this repository.`,
        onSome: (missing) =>
          `${branch} has no base to compare with: its base branch ${missing} is not in this repository.`,
      }),
    on_base: () =>
      `This folder is on ${branch}, the base branch itself, so there is no branch to compare and no branch commits to list.`,
    unrelated: () =>
      `${branch} shares no commit with ${base}, so the two cannot be compared.`,
  };

  return words[unavailable.reason]();
};

const reviewCaption = ({ source }: ReviewShown): string => {
  if (source._tag === "Branch") {
    return `Commits on ${source.branch} since it left ${source.base}, from ${shortSha(source.from)} to ${shortSha(source.to)}.`;
  }

  const named = `Commit ${shortSha(source.sha)}`;

  return Option.isNone(source.parent)
    ? `${named}, the first in this repository: ${source.subject}`
    : `${named}: ${source.subject}`;
};

const backToCommits = (h: H) =>
  h.button
    .attrs({ type: "button", "data-slot": "changes-back-to-commits" })
    .class(
      classNames(
        "mx-(--space-3) mt-(--space-3) flex cursor-pointer items-center gap-1 self-start rounded-(--radius-small) px-1 py-0.5 text-ink-2 hover:text-ink-1",
        TYPE.small,
        FOCUS_RING
      )
    )
    .on("click", ChangesPanelMessage.PickedScope({ value: "commits" }))
    .children(Icon(h, "ChevronLeft", "small"), "All commits");

const reviewView = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  summary: ReviewSummary
) => {
  if (summary._tag === "Unavailable") {
    return notice(h, unavailableText(summary), "status");
  }

  return h.div
    .class("flex flex-col")
    .children(
      summary.source._tag === "Commit" && backToCommits(h),
      caption(h, reviewCaption(summary)),
      filesView(
        h,
        props,
        model,
        reviewListing(summary, model.ignoreWhitespace),
        summary.files,
        summary.omittedFiles,
        summary.source._tag === "Branch"
          ? "The branch changed no file in this folder."
          : "This commit changed no file in this folder."
      )
    );
};

const commitsView = (h: H, list: CommitList) => {
  if (list._tag === "Unavailable") {
    return notice(h, unavailableText(list), "status");
  }

  if (list.commits.length === 0) {
    return notice(
      h,
      "No commit on this branch since it left its base touches this folder.",
      "status"
    );
  }

  return h.div.class("flex flex-col").children(
    caption(
      h,
      list.truncated
        ? `The newest ${String(list.commits.length)} commits on this branch since it left its base that touch this folder. Older ones are not listed.`
        : "The commits on this branch since it left its base that touch this folder, newest first."
    ),
    h.ul.attr("data-slot", "changes-commits").children(
      list.commits.map((commit) =>
        h.li.key(commit.sha).children(
          h.button
            .attrs({
              type: "button",
              title: commit.sha,
              "aria-label": `Show commit ${shortSha(commit.sha)}: ${commit.subject}`,
              "data-slot": "changes-commit",
            })
            .class(
              classNames(
                "flex w-full cursor-pointer flex-col gap-0.5 border-b border-stroke-1 px-(--space-3) py-(--space-2) text-start hover:bg-select-1",
                FOCUS_RING_INSET
              )
            )
            .on(
              "click",
              ChangesPanelMessage.PickedScope({
                value: `${COMMIT_PREFIX}${commit.sha}`,
              })
            )
            .children(
              h.span
                .class("line-clamp-2 text-ink-1", TYPE.small)
                .children(
                  commit.subject === "" ? "(no subject)" : commit.subject
                ),
              h.span
                .class("flex gap-(--space-2) text-ink-3", TYPE.micro)
                .children(
                  h.span
                    .class("font-(family-name:--font-code)")
                    .children(shortSha(commit.sha)),
                  h.span.class(MEASURED).children(timeText(commit.at))
                )
            )
        )
      )
    )
  );
};

const commentCount = (count: number): string =>
  `${String(count)} ${count === 1 ? "comment" : "comments"}`;

const reviewTray = (h: H, comments: ReadonlyArray<DiffComment>) =>
  comments.length > 0 &&
  h.section
    .attrs({
      "aria-label": "Review comments",
      "data-slot": "changes-review-comments",
    })
    .class("shrink-0 border-t border-stroke-1 bg-surface-raised")
    .children(
      h.ul.class("max-h-40 overflow-y-auto py-(--space-1)").children(
        comments.map((comment) =>
          h.li
            .key(comment.id)
            .class(
              "flex items-start gap-(--space-2) px-(--space-3) py-(--space-1)"
            )
            .children(
              h.div
                .class("min-w-0 flex-1", TYPE.small)
                .children(
                  h.p
                    .class("truncate text-ink-2")
                    .children(
                      h.span
                        .class("font-(family-name:--font-code)")
                        .children(comment.path),
                      `, ${comment.range}`
                    ),
                  h.p.class("line-clamp-2 text-ink-1").children(comment.text)
                ),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Remove the comment on ${comment.path}, ${comment.range}`,
                  title: "Remove comment",
                })
                .class(buttonClass("ghost", "small"), "w-7 px-0")
                .on(
                  "click",
                  ChangesPanelMessage.RemovedComment({ id: comment.id })
                )
                .children(Icon(h, "Trash2", "small"))
            )
        )
      ),
      h.div
        .attr("data-slot", "changes-review-actions")
        .class(
          "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 px-(--space-3) py-(--space-2)"
        )
        .children(
          h.span
            .class("min-w-0 flex-1 text-ink-3", TYPE.small)
            .children(commentCount(comments.length)),
          h.button
            .attrs({ type: "button" })
            .class(buttonClass("primary", "small"))
            .on("click", ChangesPanelMessage.ClickedSendComments())
            .children("Send comments")
        )
    );

const loading = (h: H) => notice(h, "Loading the changes", "status");

const failed = (h: H) => notice(h, "The changes could not be loaded.", "alert");

interface BodyResults {
  readonly summary: AsyncResult.AsyncResult<ChangesSummary, BrainCallFailed>;
  readonly review: AsyncResult.AsyncResult<ReviewSummary, BrainCallFailed>;
  readonly commits: AsyncResult.AsyncResult<CommitList, BrainCallFailed>;
}

const bodyView = (
  h: H,
  props: ChangesPanelProps,
  model: ChangesPanelModel,
  { commits, review, summary }: BodyResults
) => {
  if (model.scope._tag === "Commits") {
    return AsyncResult.matchWithError(commits, {
      onInitial: () => loading(h),
      onError: (failure) => notice(h, changesFailureText(failure), "alert"),
      onDefect: () => failed(h),
      onSuccess: ({ value }) => commitsView(h, value),
    });
  }

  if (model.scope._tag === "Branch" || model.scope._tag === "Commit") {
    return AsyncResult.matchWithError(review, {
      onInitial: () => loading(h),
      onError: (failure) => notice(h, changesFailureText(failure), "alert"),
      onDefect: () => failed(h),
      onSuccess: ({ value }) => reviewView(h, props, model, value),
    });
  }

  return AsyncResult.matchWithError(summary, {
    onInitial: () => loading(h),
    onError: (failure) => notice(h, changesFailureText(failure), "alert"),
    onDefect: () => failed(h),
    onSuccess: ({ value }) => summaryView(h, props, model, value),
  });
};

const followRun = (
  model: ChangesPanelModel,
  summary: Option.Option<ChangesSummary>,
  turn: CheckpointTurn
): boolean =>
  rangeOfScope(model.scope, model.ignoreWhitespace).pipe(Option.isSome)
    ? summaryBehind(summary, turn)
    : Option.exists(model.seenRun, (seen) => seen !== turn);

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
    layout: "unified",
    roomy: false,
    seenRun: Option.none(),
    comments: [],
  }),
  update: {
    PickedScope: ($, { value }) =>
      Option.match(scopeOfValue(value), {
        onNone: () => $.model,
        onSome: (scope) => $.set(freshScope($.model, scope)),
      }),
    Focused: ($, { path, scope }) =>
      Option.match(scopeOfValue(scope), {
        onNone: () => $.model,
        onSome: (picked) => {
          const fresh = freshScope($.model, picked);

          return $.set(
            Option.match(path, {
              onNone: () => fresh,
              onSome: (shown) => ({
                ...withFileOpen(fresh, shown, true),
                focus: Option.some(shown),
                focusCount: fresh.focusCount + 1,
              }),
            })
          );
        },
      }),
    ToggledWhitespace: ($) =>
      $.evolve({ ignoreWhitespace: !$.model.ignoreWhitespace }),
    ClickedRefresh: ($) => $.run(...refreshOf($.props, $.model)),
    SawCheckpoint: ($, { turn }) => {
      const next = { ...$.model, seenRun: Option.some(turn) };

      return followRun($.model, summaryOf($.queries.summary), turn)
        ? $.set(next).run(...refreshOf($.props, $.model))
        : $.set(next);
    },
    ToggledFile: ($, { path }) => {
      const defaults = openByDefault(
        filesOf(summaryOf($.queries.summary), reviewOf($.queries.review))
      );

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
    ChangedLayout: ($, { layout }) => $.evolve({ layout: () => layout }),
    MeasuredRoom: ($, { roomy }) => $.evolve({ roomy: () => roomy }),
    Commented: ($, { draft, listing, path }) =>
      $.run(
        ChangeReviewComments.make({
          threadId: $.props.threadId,
          change: ReviewChange.Added({
            comment: {
              id: commentId(listing, path, draft),
              path,
              listing,
              ...draft,
            },
          }),
        })
      ),
    RemovedComment: ($, { id }) =>
      $.run(
        ChangeReviewComments.make({
          threadId: $.props.threadId,
          change: ReviewChange.Removed({ id }),
        })
      ),
    ClickedSendComments: ($) =>
      $.props.hasComposer && $.model.comments.length > 0
        ? $.run(
            ChangeReviewComments.make({
              threadId: $.props.threadId,
              change: ReviewChange.Sent(),
            })
          )
        : $.model,
    GotComments: ($, { comments }) => $.evolve({ comments: () => comments }),
  },
  subscriptions: ({ props }) => [
    diffLayoutChanges,
    reviewComments(props.threadId),
    ...focusRequests(props.focus),
  ],
  view: (h, model) => {
    const { props } = h;
    const marks = Option.match(summaryOf(h.queries.summary), {
      onNone: () => marksOfView(h.queries.checkpoints),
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
          .onMount(
            ChangesRoom().pipe(
              Mount.map((roomy) => ChangesPanelMessage.MeasuredRoom({ roomy }))
            )
          )
          .children(bodyView(h, props, model, h.queries)),
        props.hasComposer && reviewTray(h, model.comments)
      );
  },
});
