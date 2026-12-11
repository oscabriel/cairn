import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { DiffLayout } from "../../../domain/ClientSettings.ts";
import { buttonClass } from "../../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  FOCUS_RING_INSET,
  FONT_UI,
  HIT_HEIGHT,
  TOUCH_INPUT_TEXT,
  TYPE,
} from "../../../kit/Classes.ts";
import { Icon } from "../../../kit/Icons.ts";
import { FilePatchQuery } from "../../../queries/ChangesQueries.ts";
import { ChangesRange } from "../../../queries/ChangesWire.ts";
import type { FilePatch } from "../../../queries/ChangesWire.ts";
import { ReviewPatchQuery } from "../../../queries/ReviewQueries.ts";
import { ReviewRange } from "../../../queries/ReviewWire.ts";
import { callFailureText } from "../../Describe.ts";
import type { CallFailure } from "../../Describe.ts";
import { highlightedLines } from "../ChatMarkdown.ts";
import { HighlightedCode } from "../HighlightedCode.ts";
import type { HighlightLine } from "../SyntaxHighlight.ts";
import {
  CommentDraft,
  commentDraftOf,
  DiffComment,
  isCommentable,
  isSelected,
  LineSelection,
  numberedLines,
  rangeLabel,
  selectionBounds,
  steppedLine,
} from "./DiffComments.ts";

export type PatchLineKind = "added" | "removed" | "context" | "note";

export interface PatchLine {
  readonly kind: PatchLineKind;
  readonly oldLine: Option.Option<number>;
  readonly newLine: Option.Option<number>;
  readonly text: string;
}

export interface PatchHunk {
  readonly header: string;
  readonly lines: ReadonlyArray<PatchLine>;
}

export const changesFailureText = (failure: CallFailure): string =>
  Option.match(failure.detail ?? Option.none(), {
    onNone: () => callFailureText(failure),
    onSome: (message) => message,
  });

const HUNK_HEADER = /^@@ -(?<old>\d+)(?:,\d+)? \+(?<new>\d+)(?:,\d+)? @@/u;

interface Counting {
  readonly hunks: Array<{ header: string; lines: Array<PatchLine> }>;
  oldLine: number;
  newLine: number;
}

const lineOf = (counting: Counting, line: string): PatchLine => {
  const sign = line.charAt(0);
  const text = line.slice(1);

  if (sign === "+") {
    counting.newLine += 1;

    return {
      kind: "added",
      oldLine: Option.none(),
      newLine: Option.some(counting.newLine - 1),
      text,
    };
  }

  if (sign === "-") {
    counting.oldLine += 1;

    return {
      kind: "removed",
      oldLine: Option.some(counting.oldLine - 1),
      newLine: Option.none(),
      text,
    };
  }

  if (sign === "\\") {
    return {
      kind: "note",
      oldLine: Option.none(),
      newLine: Option.none(),
      text: line.slice(2),
    };
  }

  counting.oldLine += 1;
  counting.newLine += 1;

  return {
    kind: "context",
    oldLine: Option.some(counting.oldLine - 1),
    newLine: Option.some(counting.newLine - 1),
    text,
  };
};

export const parseFilePatch = (patch: string): ReadonlyArray<PatchHunk> => {
  const counting: Counting = { hunks: [], oldLine: 0, newLine: 0 };
  const rows = patch.endsWith("\n") ? patch.slice(0, -1) : patch;

  for (const line of rows === "" ? [] : rows.split("\n")) {
    const header = HUNK_HEADER.exec(line);
    const current = counting.hunks.at(-1);

    if (header !== null) {
      counting.oldLine = Number(header.groups?.old);
      counting.newLine = Number(header.groups?.new);
      counting.hunks.push({ header: line, lines: [] });
    } else if (current !== undefined) {
      current.lines.push(lineOf(counting, line));
    }
  }

  return counting.hunks;
};

export const fenceOfPath = (path: string): string => {
  const base = path.split("/").at(-1) ?? path;
  const dot = base.lastIndexOf(".");

  return (dot <= 0 ? base : base.slice(dot + 1)).toLowerCase();
};

interface Sides {
  readonly old: string;
  readonly new: string;
}

const sidesOf = (hunks: ReadonlyArray<PatchHunk>): Sides => {
  const lines = hunks.flatMap((hunk) => hunk.lines);
  const join = (kinds: ReadonlyArray<PatchLineKind>) =>
    lines
      .filter((line) => kinds.includes(line.kind))
      .map((line) => line.text)
      .join("\n");

  return { old: join(["context", "removed"]), new: join(["context", "added"]) };
};

const SIGN: Readonly<Record<PatchLineKind, string>> = {
  added: "+",
  removed: "-",
  context: " ",
  note: "\\",
};

export const PatchSource = Schema.Union([
  Schema.TaggedStruct("Checkpoints", { range: ChangesRange }),
  Schema.TaggedStruct("Review", { range: ReviewRange }),
]);

export type PatchSource = typeof PatchSource.Type;

export const DiffViewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  source: PatchSource,
  path: Schema.String,
  layout: DiffLayout,
  commentable: Schema.Boolean,
  comments: Schema.Array(DiffComment),
});

export type DiffViewProps = typeof DiffViewProps.Type;

export const DiffViewModel = Schema.Struct({
  selection: Schema.Option(LineSelection),
  cursor: Schema.Option(Schema.Int),
  keyed: Schema.Boolean,
  drafting: Schema.Boolean,
  draft: Schema.String,
});

export type DiffViewModel = typeof DiffViewModel.Type;

export const DiffViewMessage = UiSchema.TaggedEnum({
  PickedLine: { index: Schema.Int, extend: Schema.Boolean },
  SteppedLine: {
    index: Schema.Int,
    step: Schema.Literals([1, -1]),
    extend: Schema.Boolean,
  },
  ClearedSelection: {},
  OpenedDraft: {},
  TypedDraft: { text: Schema.String },
  CancelledDraft: {},
  SubmittedDraft: {},
  RemovedComment: { id: Schema.String },
});

export type DiffViewMessage = typeof DiffViewMessage.Type;

export const DiffViewEvents = UiSchema.TaggedEnum({
  Commented: { draft: CommentDraft },
  Removed: { id: Schema.String },
});

export type DiffViewEvents = typeof DiffViewEvents.Type;

const DiffViewDef = Html.component({
  name: "DiffView",
  props: DiffViewProps,
  model: DiffViewModel,
  message: DiffViewMessage,
  events: DiffViewEvents,
  queries: {
    patch: {
      query: FilePatchQuery,
      args: ({ props }) =>
        props.source._tag === "Checkpoints"
          ? {
              brainId: props.brainId,
              threadId: props.threadId,
              range: props.source.range,
              path: props.path,
            }
          : undefined,
    },
    reviewPatch: {
      query: ReviewPatchQuery,
      args: ({ props }) =>
        props.source._tag === "Review"
          ? {
              brainId: props.brainId,
              threadId: props.threadId,
              range: props.source.range,
              path: props.path,
            }
          : undefined,
    },
  },
});

export const FocusLine = Mount.make(
  "FocusDiffLine",
  { args: { index: Schema.Int } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.focus();
      })
    ).pipe(Effect.as(Component.noop))
);

export const FocusComment = Mount.make(
  "FocusDiffComment",
  { args: { start: Schema.Int } },
  (node: HTMLTextAreaElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.focus();
        node.setSelectionRange(node.value.length, node.value.length);
      })
    ).pipe(Effect.as(Component.noop))
);

type H = Html.H<DiffViewMessage>;

const notice = (h: H, text: string, role: "status" | "alert") =>
  h.p
    .attrs({ role, "data-slot": "diff-notice" })
    .class(
      "px-(--space-3) py-(--space-2)",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.small
    )
    .children(text);

export interface ShownLine {
  readonly kind: PatchLineKind;
  readonly oldLine: Option.Option<number>;
  readonly newLine: Option.Option<number>;
  readonly tokens: HighlightLine;
}

export const highlightHunk = (
  hunks: ReadonlyArray<PatchHunk>,
  oldLines: ReadonlyArray<HighlightLine>,
  newLines: ReadonlyArray<HighlightLine>
): ReadonlyArray<ReadonlyArray<ShownLine>> => {
  let oldAt = 0;
  let newAt = 0;
  const tokensOf = (line: PatchLine): HighlightLine => {
    if (line.kind === "note") {
      return [{ kind: "comment", text: line.text }];
    }

    const shown = line.kind === "removed" ? oldLines[oldAt] : newLines[newAt];

    oldAt += line.kind === "added" ? 0 : 1;
    newAt += line.kind === "removed" ? 0 : 1;

    return shown ?? [{ kind: "plain", text: line.text }];
  };

  return hunks.map((hunk) =>
    hunk.lines.map((line) => ({
      kind: line.kind,
      oldLine: line.oldLine,
      newLine: line.newLine,
      tokens: tokensOf(line),
    }))
  );
};

export interface SplitPair<A> {
  readonly old: Option.Option<A>;
  readonly new: Option.Option<A>;
}

export const pairedLines = <A extends { readonly kind: PatchLineKind }>(
  lines: ReadonlyArray<A>
): ReadonlyArray<SplitPair<A>> => {
  const rows: Array<SplitPair<A>> = [];
  const held: { removed: Array<A>; added: Array<A> } = {
    removed: [],
    added: [],
  };
  const flush = () => {
    const count = Math.max(held.removed.length, held.added.length);

    for (let index = 0; index < count; index += 1) {
      rows.push({
        old: Option.fromUndefinedOr(held.removed[index]),
        new: Option.fromUndefinedOr(held.added[index]),
      });
    }

    held.removed = [];
    held.added = [];
  };
  let previous: PatchLineKind = "context";

  for (const line of lines) {
    if (line.kind === "removed") {
      if (held.added.length > 0) {
        flush();
      }

      held.removed.push(line);
      previous = "removed";
    } else if (line.kind === "added") {
      held.added.push(line);
      previous = "added";
    } else if (line.kind === "note" && previous === "removed") {
      held.removed.push(line);
    } else if (line.kind === "note" && previous === "added") {
      held.added.push(line);
    } else {
      flush();
      rows.push({ old: Option.some(line), new: Option.some(line) });
      previous = "context";
    }
  }

  flush();

  return rows;
};

const numberText = (line: Option.Option<number>): string =>
  Option.match(line, { onNone: () => "", onSome: String });

const GUTTER = "tool-gutter w-10 ps-1 pe-2";

interface IndexedLine extends ShownLine {
  readonly index: number;
}

interface LineState {
  readonly commentable: boolean;
  readonly selection: Option.Option<LineSelection>;
  readonly cursor: number;
  readonly keyed: boolean;
}

interface ShownRow<Node> {
  readonly indices: ReadonlyArray<number>;
  readonly node: Node;
}

const indexedHunks = (
  shown: ReadonlyArray<ReadonlyArray<ShownLine>>
): ReadonlyArray<ReadonlyArray<IndexedLine>> => {
  let next = 0;

  return shown.map((lines) =>
    lines.map((line) => {
      next += 1;

      return { ...line, index: next - 1 };
    })
  );
};

const lineKey =
  (index: number, selection: Option.Option<LineSelection>) =>
  (key: Html.KeyPayload): DiffViewMessage | undefined => {
    if (key.composing || key.ctrl || key.meta || key.alt) {
      return undefined;
    }

    if (key.key === "ArrowDown" || key.key === "ArrowUp") {
      return DiffViewMessage.SteppedLine({
        index,
        step: key.key === "ArrowDown" ? 1 : -1,
        extend: key.shift,
      });
    }

    return key.key === "Escape" && Option.isSome(selection)
      ? DiffViewMessage.ClearedSelection()
      : undefined;
  };

const controlsLine = (side: "old" | "new", kind: PatchLineKind): boolean =>
  kind !== "note" && (side === "old") === (kind === "removed");

const lineNumber = (
  h: H,
  state: LineState,
  line: IndexedLine,
  side: "old" | "new",
  slot: Option.Option<string>,
  shape: string
) => {
  const text = numberText(side === "old" ? line.oldLine : line.newLine);
  const slotAttr = Option.getOrUndefined(slot);

  if (!state.commentable || !controlsLine(side, line.kind)) {
    return h.span.attr("data-slot", slotAttr).class(shape).children(text);
  }

  const control = h.button
    .attrs({
      type: "button",
      "data-slot": slotAttr,
      "data-line": String(line.index),
      "aria-label": `Select ${rangeLabel([line])}`,
      "aria-pressed": isSelected(state.selection, line.index)
        ? "true"
        : "false",
      tabindex: state.cursor === line.index ? "0" : "-1",
    })
    .class(
      shape,
      "cursor-pointer hover:text-ink-1 aria-pressed:text-ink-1 pointer-coarse:flex pointer-coarse:items-start pointer-coarse:justify-end",
      HIT_HEIGHT,
      FOCUS_RING_INSET
    )
    .on("click", ({ shift }) =>
      DiffViewMessage.PickedLine({ index: line.index, extend: shift })
    )
    .on("keydown", lineKey(line.index, state.selection), {
      preventDefault: true,
    })
    .children(text);

  return state.keyed && state.cursor === line.index
    ? control.onMount(FocusLine({ index: line.index }))
    : control;
};

const SELECTED_ROW = "shadow-[inset_3px_0_0_var(--accent)]";

const hunkHeader = (h: H, header: string, index: number) =>
  h.div
    .key(`h${String(index)}`)
    .attr("data-diff", "hunk")
    .class("diff-row bg-select-1 text-ink-3")
    .children(
      h.span.class(GUTTER).children(""),
      h.span.class(GUTTER, "left-10").children(""),
      h.span.class("tool-code-text").children(header)
    );

const unifiedRows = (
  h: H,
  state: LineState,
  hunks: ReadonlyArray<PatchHunk>,
  shown: ReadonlyArray<ReadonlyArray<IndexedLine>>
) =>
  hunks.flatMap((hunk, hunkIndex) => [
    { indices: [], node: hunkHeader(h, hunk.header, hunkIndex) },
    ...(shown[hunkIndex] ?? []).map((line) => ({
      indices: [line.index],
      node: h.div
        .key(`${String(hunkIndex)}:${String(line.index)}`)
        .attrs({
          "data-diff": line.kind,
          "data-selected": isSelected(state.selection, line.index)
            ? "true"
            : undefined,
        })
        .class(
          "diff-row",
          isSelected(state.selection, line.index) && SELECTED_ROW
        )
        .children(
          lineNumber(
            h,
            state,
            line,
            "old",
            Option.some("diff-old-line"),
            GUTTER
          ),
          lineNumber(
            h,
            state,
            line,
            "new",
            Option.some("diff-new-line"),
            classNames(GUTTER, "left-10")
          ),
          h.span.class("diff-sign").children(SIGN[line.kind]),
          h.span
            .class("tool-code-text")
            .children(highlightedLines(h, [line.tokens]))
        ),
    })),
  ]);

const SIDE_WASH: Readonly<Record<PatchLineKind, string>> = {
  added: "bg-(--diff-added-wash)",
  removed: "bg-(--diff-removed-wash)",
  context: "",
  note: "",
};

const SIDE_SIGN: Readonly<Record<PatchLineKind, string>> = {
  added: "text-diff-added",
  removed: "text-diff-removed",
  context: "text-ink-3",
  note: "text-ink-3",
};

const splitSide = (
  h: H,
  state: LineState,
  side: "old" | "new",
  line: Option.Option<IndexedLine>
) => {
  const cell = "flex min-w-0 items-start";

  return Option.match(line, {
    onNone: () =>
      h.div
        .attrs({ "data-side": side, "data-diff": "empty" })
        .class(cell, "bg-select-1"),
    onSome: (shown) =>
      h.div
        .attrs({
          "data-side": side,
          "data-diff": shown.kind,
          "data-selected": isSelected(state.selection, shown.index)
            ? "true"
            : undefined,
        })
        .class(
          cell,
          SIDE_WASH[shown.kind],
          isSelected(state.selection, shown.index) && SELECTED_ROW
        )
        .children(
          lineNumber(
            h,
            state,
            shown,
            side,
            Option.none(),
            "w-10 shrink-0 ps-1 pe-2 text-end text-ink-3 select-none tabular-nums"
          ),
          h.span
            .class(
              "w-5 shrink-0 text-center select-none",
              SIDE_SIGN[shown.kind]
            )
            .children(SIGN[shown.kind]),
          h.span
            .class(
              "min-w-0 flex-1 pe-2 whitespace-pre-wrap [overflow-wrap:anywhere]"
            )
            .children(highlightedLines(h, [shown.tokens]))
        ),
  });
};

const splitRows = (
  h: H,
  state: LineState,
  hunks: ReadonlyArray<PatchHunk>,
  shown: ReadonlyArray<ReadonlyArray<IndexedLine>>
) =>
  hunks.flatMap((hunk, hunkIndex) => [
    {
      indices: [],
      node: h.div
        .key(`h${String(hunkIndex)}`)
        .attr("data-diff", "hunk")
        .class("bg-select-1 px-2 text-ink-3 whitespace-pre-wrap")
        .children(hunk.header),
    },
    ...pairedLines(shown[hunkIndex] ?? []).map((pair, index) => ({
      indices: [
        ...Option.toArray(Option.map(pair.old, (line) => line.index)),
        ...Option.toArray(Option.map(pair.new, (line) => line.index)),
      ],
      node: h.div
        .key(`${String(hunkIndex)}:${String(index)}`)
        .attr("data-slot", "diff-split-row")
        .class("grid grid-cols-2 divide-x divide-stroke-1")
        .children(
          splitSide(h, state, "old", pair.old),
          splitSide(h, state, "new", pair.new)
        ),
    })),
  ]);

const lastRowWithin = <Node>(
  rows: ReadonlyArray<ShownRow<Node>>,
  start: number,
  end: number
): number =>
  rows.findLastIndex((row) =>
    row.indices.some((index) => index >= start && index <= end)
  );

const EXTRA = classNames(
  "sticky left-0 border-y border-stroke-1 px-(--space-3) py-(--space-2)",
  FONT_UI,
  TYPE.small
);

const commentCard = (h: H, comment: DiffComment) =>
  h.div
    .key(`c:${comment.id}`)
    .attrs({
      "data-slot": "diff-comment",
      "aria-label": `Comment on ${comment.range}`,
    })
    .class(
      EXTRA,
      "flex items-start gap-(--space-2) border-s-2 border-s-accent bg-accent-wash"
    )
    .children(
      h.span
        .class("mt-0.5 shrink-0 text-accent-text")
        .children(Icon(h, "MessageCircle", "small")),
      h.div
        .class("min-w-0 flex-1")
        .children(
          h.p.class("text-ink-3", TYPE.micro).children(comment.range),
          h.p
            .class("whitespace-pre-wrap text-ink-1 [overflow-wrap:anywhere]")
            .children(comment.text)
        ),
      h.button
        .attrs({
          type: "button",
          "aria-label": `Remove the comment on ${comment.range}`,
          title: "Remove comment",
        })
        .class(buttonClass("ghost", "small"), "w-7 px-0")
        .on("click", DiffViewMessage.RemovedComment({ id: comment.id }))
        .children(Icon(h, "Trash2", "small"))
    );

const draftKey = (key: Html.KeyPayload): DiffViewMessage | undefined => {
  if (key.composing) {
    return undefined;
  }

  if (key.key === "Escape") {
    return DiffViewMessage.CancelledDraft();
  }

  return key.key === "Enter" && (key.ctrl || key.meta)
    ? DiffViewMessage.SubmittedDraft()
    : undefined;
};

const selectionView = (
  h: H,
  model: DiffViewModel,
  start: number,
  label: string
) =>
  model.drafting
    ? h.div
        .key("draft")
        .attr("data-slot", "diff-comment-draft")
        .class(EXTRA, "flex flex-col gap-(--space-2) bg-surface-raised")
        .children(
          h.textarea
            .attrs({
              "aria-label": `Comment on ${label}`,
              placeholder: "Add a comment for the agent",
              rows: "3",
              value: model.draft,
            })
            .class(
              "w-full resize-y rounded-(--radius-small) border border-stroke-2 bg-surface-panel px-2 py-1.5 text-ink-1 placeholder:text-ink-3",
              TYPE.ui,
              FOCUS_RING,
              TOUCH_INPUT_TEXT
            )
            .onMount(FocusComment({ start }))
            .on("input", ({ value }) =>
              DiffViewMessage.TypedDraft({ text: value })
            )
            .on("keydown", draftKey, { preventDefault: true }),
          h.div
            .attr("data-slot", "diff-comment-actions")
            .class("flex flex-wrap items-center justify-end gap-(--space-1-5)")
            .children(
              h.button
                .attrs({ type: "button" })
                .class(buttonClass("ghost", "small"))
                .on("click", DiffViewMessage.CancelledDraft())
                .children("Cancel"),
              h.button
                .attrs({ type: "button" })
                .class(buttonClass("primary", "small"))
                .disabled(model.draft.trim() === "")
                .on("click", DiffViewMessage.SubmittedDraft())
                .children("Comment")
            )
        )
    : h.div
        .key("selection")
        .attr("data-slot", "diff-selection")
        .class(
          EXTRA,
          "flex flex-wrap items-center gap-(--space-2) bg-surface-raised"
        )
        .children(
          h.span
            .class("min-w-0 flex-1 text-ink-2")
            .children(`Selected ${label}`),
          h.button
            .attrs({ type: "button" })
            .class(buttonClass("ghost", "small"))
            .on("click", DiffViewMessage.ClearedSelection())
            .children("Clear"),
          h.button
            .attrs({ type: "button", "aria-label": `Comment on ${label}` })
            .class(buttonClass("primary", "small"))
            .on("click", DiffViewMessage.OpenedDraft())
            .children(Icon(h, "MessageCircle", "small"), "Comment")
        );

const withExtras = <Node>(
  h: H,
  model: DiffViewModel,
  comments: ReadonlyArray<DiffComment>,
  hunks: ReadonlyArray<PatchHunk>,
  rows: ReadonlyArray<ShownRow<Node>>
) => {
  const selected = Option.map(model.selection, (selection) => {
    const { end, start } = selectionBounds(selection);
    const lines = numberedLines(hunks)
      .slice(start, end + 1)
      .filter(isCommentable);

    return {
      at: lastRowWithin(rows, start, end),
      view: selectionView(h, model, start, rangeLabel(lines)),
    };
  });

  return rows.flatMap((row, at) => [
    row.node,
    ...comments
      .filter(
        (comment) => lastRowWithin(rows, comment.start, comment.end) === at
      )
      .map((comment) => commentCard(h, comment)),
    ...Option.toArray(
      Option.flatMap(selected, (shown) =>
        shown.at === at ? Option.some(shown.view) : Option.none()
      )
    ),
  ]);
};

const firstCommentable = (hunks: ReadonlyArray<PatchHunk>): number =>
  Math.max(0, numberedLines(hunks).findIndex(isCommentable));

const patchView = (
  h: H,
  props: DiffViewProps,
  model: DiffViewModel,
  patch: FilePatch
) => {
  const hunks = parseFilePatch(patch.patch);
  const sides = sidesOf(hunks);
  const fence = fenceOfPath(patch.path);
  const state: LineState = {
    commentable: props.commentable,
    selection: model.selection,
    cursor: Option.getOrElse(model.cursor, () => firstCommentable(hunks)),
    keyed: model.keyed,
  };

  if (hunks.length === 0) {
    return notice(h, "No line changed in this file.", "status");
  }

  return h.div.children(
    h.div
      .attrs({
        "data-slot": "diff",
        "data-path": patch.path,
        "data-layout": props.layout,
      })
      .class(
        props.layout === "split" ? "py-1.5" : "overflow-x-auto py-1.5",
        "font-(family-name:--font-code) leading-normal",
        TYPE.small
      )
      .children(
        HighlightedCode(h, {
          key: `${patch.path}:old`,
          props: { text: sides.old, fence, streaming: false },
          view: ({ lines: oldLines }) =>
            HighlightedCode(h, {
              key: `${patch.path}:new`,
              props: { text: sides.new, fence, streaming: false },
              view: ({ lines: newLines }) => {
                const shown = indexedHunks(
                  highlightHunk(hunks, oldLines, newLines)
                );

                return h.div.children(
                  withExtras(
                    h,
                    model,
                    props.comments,
                    hunks,
                    props.layout === "split"
                      ? splitRows(h, state, hunks, shown)
                      : unifiedRows(h, state, hunks, shown)
                  )
                );
              },
            }),
        })
      ),
    patch.truncated &&
      notice(
        h,
        "This file's diff is longer than 256 KiB, so only its start is shown.",
        "status"
      )
  );
};

const loadedHunks = (
  source: PatchSource,
  patch: AsyncResult.AsyncResult<FilePatch, unknown>,
  reviewPatch: AsyncResult.AsyncResult<FilePatch, unknown>
): ReadonlyArray<PatchHunk> => {
  const result = source._tag === "Checkpoints" ? patch : reviewPatch;

  return AsyncResult.isSuccess(result) && result.value.kind !== "binary"
    ? parseFilePatch(result.value.patch)
    : [];
};

const cleared = {
  selection: Option.none(),
  drafting: false,
  draft: "",
} as const;

export const DiffView = DiffViewDef.make({
  init: () => ({
    selection: Option.none(),
    cursor: Option.none(),
    keyed: false,
    drafting: false,
    draft: "",
  }),
  update: {
    PickedLine: ($, { extend, index }) =>
      $.evolve({
        selection: (held) =>
          Option.some({
            anchor: extend
              ? Option.match(held, {
                  onNone: () => index,
                  onSome: ({ anchor }) => anchor,
                })
              : index,
            head: index,
          }),
        cursor: () => Option.some(index),
        keyed: () => false,
      }),
    SteppedLine: ($, { extend, index, step }) =>
      Option.match(
        steppedLine(
          numberedLines(
            loadedHunks($.props.source, $.queries.patch, $.queries.reviewPatch)
          ),
          index,
          step
        ),
        {
          onNone: () => $.model,
          onSome: (next) =>
            $.evolve({
              cursor: () => Option.some(next),
              keyed: () => true,
              selection: (held) =>
                extend
                  ? Option.some({
                      anchor: Option.match(held, {
                        onNone: () => index,
                        onSome: ({ anchor }) => anchor,
                      }),
                      head: next,
                    })
                  : held,
            }),
        }
      ),
    ClearedSelection: ($) => $.evolve(cleared),
    OpenedDraft: ($) => $.evolve({ drafting: () => true }),
    TypedDraft: ($, { text }) => $.evolve({ draft: () => text }),
    CancelledDraft: ($) => $.evolve(cleared),
    SubmittedDraft: ($) =>
      Option.match(
        Option.flatMap($.model.selection, (selection) =>
          commentDraftOf(
            loadedHunks($.props.source, $.queries.patch, $.queries.reviewPatch),
            selection,
            $.model.draft
          )
        ),
        {
          onNone: () => $.model,
          onSome: (draft) =>
            $.evolve(cleared).emit(DiffViewEvents.Commented({ draft })),
        }
      ),
    RemovedComment: ($, { id }) => $.emit(DiffViewEvents.Removed({ id })),
  },
  view: (h, model) =>
    AsyncResult.matchWithError(
      h.props.source._tag === "Checkpoints"
        ? h.queries.patch
        : h.queries.reviewPatch,
      {
        onInitial: () => notice(h, "Loading the diff", "status"),
        onError: (failure) => notice(h, changesFailureText(failure), "alert"),
        onDefect: () => notice(h, "The diff could not be loaded.", "alert"),
        onSuccess: ({ value }) =>
          value.kind === "binary"
            ? notice(
                h,
                "This is a binary file, so its diff is not shown.",
                "status"
              )
            : patchView(h, h.props, model, value),
      }
    ),
});
