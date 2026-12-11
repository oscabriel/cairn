import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { DiffLayout } from "../../../domain/ClientSettings.ts";
import { TYPE } from "../../../kit/Classes.ts";
import { FilePatchQuery } from "../../../queries/ChangesQueries.ts";
import { ChangesRange } from "../../../queries/ChangesWire.ts";
import { ReviewPatchQuery } from "../../../queries/ReviewQueries.ts";
import { ReviewRange } from "../../../queries/ReviewWire.ts";
import { callFailureText } from "../../Describe.ts";
import type { CallFailure } from "../../Describe.ts";
import { highlightedLines } from "../ChatMarkdown.ts";
import { HighlightedCode } from "../HighlightedCode.ts";
import type { HighlightLine } from "../SyntaxHighlight.ts";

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
});

export type DiffViewProps = typeof DiffViewProps.Type;

const DiffViewDef = Html.component({
  name: "DiffView",
  props: DiffViewProps,
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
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

type H = Html.H<never>;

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
  hunks: ReadonlyArray<PatchHunk>,
  shown: ReadonlyArray<ReadonlyArray<ShownLine>>
) =>
  hunks.flatMap((hunk, hunkIndex) => [
    hunkHeader(h, hunk.header, hunkIndex),
    ...(shown[hunkIndex] ?? []).map((line, index) =>
      h.div
        .key(`${String(hunkIndex)}:${String(index)}`)
        .attr("data-diff", line.kind)
        .class("diff-row")
        .children(
          h.span
            .attr("data-slot", "diff-old-line")
            .class(GUTTER)
            .children(numberText(line.oldLine)),
          h.span
            .attr("data-slot", "diff-new-line")
            .class(GUTTER, "left-10")
            .children(numberText(line.newLine)),
          h.span.class("diff-sign").children(SIGN[line.kind]),
          h.span
            .class("tool-code-text")
            .children(highlightedLines(h, [line.tokens]))
        )
    ),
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
  side: "old" | "new",
  line: Option.Option<ShownLine>
) => {
  const cell = "flex min-w-0 items-start";

  return Option.match(line, {
    onNone: () =>
      h.div
        .attrs({ "data-side": side, "data-diff": "empty" })
        .class(cell, "bg-select-1"),
    onSome: (shown) =>
      h.div
        .attrs({ "data-side": side, "data-diff": shown.kind })
        .class(cell, SIDE_WASH[shown.kind])
        .children(
          h.span
            .class(
              "w-10 shrink-0 ps-1 pe-2 text-end text-ink-3 select-none tabular-nums"
            )
            .children(
              numberText(side === "old" ? shown.oldLine : shown.newLine)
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
  hunks: ReadonlyArray<PatchHunk>,
  shown: ReadonlyArray<ReadonlyArray<ShownLine>>
) =>
  hunks.flatMap((hunk, hunkIndex) => [
    h.div
      .key(`h${String(hunkIndex)}`)
      .attr("data-diff", "hunk")
      .class("bg-select-1 px-2 text-ink-3 whitespace-pre-wrap")
      .children(hunk.header),
    ...pairedLines(shown[hunkIndex] ?? []).map((pair, index) =>
      h.div
        .key(`${String(hunkIndex)}:${String(index)}`)
        .attr("data-slot", "diff-split-row")
        .class("grid grid-cols-2 divide-x divide-stroke-1")
        .children(splitSide(h, "old", pair.old), splitSide(h, "new", pair.new))
    ),
  ]);

const patchView = (
  h: H,
  layout: DiffLayout,
  path: string,
  patch: string,
  truncated: boolean
) => {
  const hunks = parseFilePatch(patch);
  const sides = sidesOf(hunks);
  const fence = fenceOfPath(path);

  if (hunks.length === 0) {
    return notice(h, "No line changed in this file.", "status");
  }

  return h.div.children(
    h.div
      .attrs({ "data-slot": "diff", "data-path": path, "data-layout": layout })
      .class(
        layout === "split" ? "py-1.5" : "overflow-x-auto py-1.5",
        "font-(family-name:--font-code) leading-normal",
        TYPE.small
      )
      .children(
        HighlightedCode(h, {
          key: `${path}:old`,
          props: { text: sides.old, fence, streaming: false },
          view: ({ lines: oldLines }) =>
            HighlightedCode(h, {
              key: `${path}:new`,
              props: { text: sides.new, fence, streaming: false },
              view: ({ lines: newLines }) => {
                const shown = highlightHunk(hunks, oldLines, newLines);

                return h.div.children(
                  layout === "split"
                    ? splitRows(h, hunks, shown)
                    : unifiedRows(h, hunks, shown)
                );
              },
            }),
        })
      ),
    truncated &&
      notice(
        h,
        "This file's diff is longer than 256 KiB, so only its start is shown.",
        "status"
      )
  );
};

export const DiffView = DiffViewDef.make({
  init: () => ({}),
  update: {},
  view: (h) =>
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
            : patchView(
                h,
                h.props.layout,
                value.path,
                value.patch,
                value.truncated
              ),
      }
    ),
});
