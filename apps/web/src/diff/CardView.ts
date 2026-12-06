// Ported from github.com/pingdotgg/t3code, apps/web/src/components/chat/ChangedFilesTree.tsx
// (`ChangedFilesCard`, `ChangedFilesTree`) and apps/web/src/components/chat/DiffStatLabel.tsx at
// fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92, through the classic card (its view deleted in W-6;
// its input stays in `Card.ts`). Kept: the header ("N changed files" and the summed stat, "Open
// diff"), the tree rows with their padding per depth, folder and file icons and per-row stats, and
// a compact count above a thousand. Changed: folders always shown open, plain lucide file icons,
// and a "N more files" line when the brain listed only the first 500. Removed: the context menu on
// files, the tooltip, and virtualization at 250 rows.
//
// The changed-files card under a turn (plan look track L7) in the Stone look: a sunken box with a
// hairline. It rests folded to one summary line, the count of changed files and their summed
// lines, which opens it (the user, 2026-10-30: a turn's whole file breakdown was too much); open,
// it lists the files as a tree. While the diff panel is on (`Panel.ts`) the header also offers
// "Open diff" and each file row opens the diff at it; while it is off the rows are plain. The
// line counts are green and red (the done and failed tones, the user, 2026-10-31), with "+" and
// "−" still saying which is which.
//
// MIT License. Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import {
  buildTurnDiffTree,
  summarizeTurnDiffStats,
} from "@cairn/client-logic/DiffTree";
import type { DiffStat, DiffTreeNode } from "@cairn/client-logic/DiffTree";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { ChevronRight, File, FileDiff, FolderOpen } from "../ui/Phosphor.ts";
import { formatCompactCount, hasNonZeroStat } from "./Card.ts";
import type { ChangedFilesCardInput } from "./Card.ts";
import { DIFF_PANEL_ENABLED } from "./Panel.ts";

/** Classic's card input, with whether the card is open and what opening or folding it sends. */
export interface ChangedFilesCardView<Msg> extends ChangedFilesCardInput<Msg> {
  readonly expanded: boolean;
  readonly onToggle: Msg;
}

/** `+3 −1`, added in the done tone and removed in the failed tone, with one label for screen readers. */
export const diffStatLabel = <Msg>(
  h: Html.H<Msg>,
  stat: DiffStat,
  className = ""
) =>
  h.span
    .attr("role", "group")
    .attr(
      "aria-label",
      `${String(stat.additions)} additions, ${String(stat.deletions)} deletions`
    )
    .class(
      classNames(
        "inline-flex shrink-0 items-center gap-(--space-1-5) font-(family-name:--font-code) tabular-nums",
        TYPE.small,
        className
      )
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("text-tone-done")
        .children(`+${formatCompactCount(stat.additions)}`),
      h.span
        .attr("aria-hidden", "true")
        .class("text-tone-failed")
        .children(`−${formatCompactCount(stat.deletions)}`)
    );

interface FlatRow {
  readonly node: DiffTreeNode;
  readonly depth: number;
}

const flatten = (
  nodes: ReadonlyArray<DiffTreeNode>,
  depth: number
): ReadonlyArray<FlatRow> =>
  nodes.flatMap((node) =>
    node.kind === "directory"
      ? [{ node, depth }, ...flatten(node.children, depth + 1)]
      : [{ node, depth }]
  );

const ROW_CLASS = classNames(
  "flex min-h-7 w-full min-w-0 items-center gap-(--space-2) rounded-(--radius-small) pe-(--space-2) text-left",
  TYPE.small
);

const statCell = <Msg>(h: Html.H<Msg>, stat: DiffStat) =>
  hasNonZeroStat(stat) && diffStatLabel(h, stat, "ms-auto");

const treeRow = <Msg>(
  h: Html.H<Msg>,
  row: FlatRow,
  hasDirectories: boolean,
  onOpen: ChangedFilesCardInput<Msg>["onOpen"]
) => {
  const padding = { paddingLeft: `${String(8 + row.depth * 14)}px` };

  if (row.node.kind === "directory") {
    return h.div
      .attr("data-changed-files-directory", row.node.path)
      .class(`${ROW_CLASS} text-ink-3`)
      .style(padding)
      .children(
        icon(h, FolderOpen, "folder-open", "size-3.5 shrink-0"),
        h.span
          .class("truncate font-(family-name:--font-code)")
          .children(row.node.name),
        statCell(h, row.node.stat)
      );
  }

  const { path } = row.node;

  const content = [
    (hasDirectories || row.depth > 0) &&
      h.span.attr("aria-hidden", "true").class("size-3.5 shrink-0"),
    icon(h, File, "file", "size-3.5 shrink-0 text-ink-3"),
    h.span
      .class("min-w-0 truncate font-(family-name:--font-code)")
      .children(row.node.name),
    statCell(h, row.node.stat),
  ];

  if (!DIFF_PANEL_ENABLED) {
    return h.div
      .attr("data-changed-files-file", path)
      .class(`${ROW_CLASS} text-ink-2`)
      .style(padding)
      .children(...content);
  }

  return h.button
    .attr("type", "button")
    .attr("data-changed-files-file", path)
    .class(
      classNames(
        ROW_CLASS,
        "cursor-pointer text-ink-2 hover:bg-select-1 hover:text-ink-1",
        HIT_HEIGHT,
        FOCUS_RING_INSET,
        FEEDBACK_MOTION
      )
    )
    .style(padding)
    .attr("aria-label", `Open the diff of ${path}`)
    .on("click", onOpen(Option.some(path)))
    .children(...content);
};

const OPEN_CLASS = classNames(
  "inline-flex h-7 cursor-pointer items-center gap-(--space-1-5) rounded-(--radius-small) px-(--space-2) text-ink-2 hover:bg-select-2 hover:text-ink-1 [&_svg]:size-3.5",
  TYPE.small,
  WEIGHT_MEDIUM,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

/** The open card's files, as a tree. */
const filesBody = <Msg>(
  h: Html.H<Msg>,
  input: ChangedFilesCardView<Msg>,
  bodyId: string
) => {
  const hasDirectories = input.files.some((file) => /[/\\]/u.test(file.path));
  const rows = flatten(buildTurnDiffTree(input.files), 0);

  return h.div
    .id(bodyId)
    .class("flex min-w-0 flex-col p-(--space-1)")
    .children(
      ...rows.map((row) => treeRow(h, row, hasDirectories, input.onOpen)),
      input.moreFiles > 0 &&
        h.p
          .class(`px-(--space-2) py-(--space-1-5) text-ink-3 ${TYPE.small}`)
          .children(
            `${String(input.moreFiles)} more file${input.moreFiles === 1 ? "" : "s"} in the diff`
          )
    );
};

/** The summary line: a button that opens or folds the card, the whole line a finger can hit. */
const SUMMARY_CLASS = classNames(
  "flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) text-start text-ink-1 hover:bg-select-1",
  TYPE.small,
  WEIGHT_MEDIUM,
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION
);

const openDiffButton = <Msg>(
  h: Html.H<Msg>,
  input: ChangedFilesCardView<Msg>
) =>
  h.button
    .attr("type", "button")
    .attr("aria-label", "Open diff")
    .class(OPEN_CLASS)
    .on(
      "click",
      input.onOpen(
        Option.map(Option.fromNullishOr(input.files[0]), (file) => file.path)
      )
    )
    .children(icon(h, FileDiff, "file-diff", ""), "Open diff");

/** The changed-files card under a turn, folded or open; nothing when the turn changed no files. */
export const changedFilesCard = <Msg>(
  h: Html.H<Msg>,
  input: ChangedFilesCardView<Msg>
) => {
  if (input.files.length === 0 && input.moreFiles === 0) {
    return null;
  }

  const count = input.files.length + input.moreFiles;
  const total = summarizeTurnDiffStats(input.files);
  const bodyId = `changed-files-${String(input.turn)}`;

  const summary = h.button
    .attr("type", "button")
    .attr("aria-expanded", input.expanded ? "true" : "false")
    .attr("aria-controls", input.expanded ? bodyId : undefined)
    .attr("data-changed-files-toggle", "true")
    .class(SUMMARY_CLASS)
    .on("click", input.onToggle)
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          `flex size-4 shrink-0 items-center justify-center text-ink-3 transition-transform duration-(--duration-feedback) ${input.expanded ? "rotate-90" : ""}`
        )
        .children(icon(h, ChevronRight, "chevron-right", "size-3")),
      h.span
        .class("min-w-0 truncate")
        .children(`${String(count)} changed file${count === 1 ? "" : "s"}`),
      hasNonZeroStat(total) && diffStatLabel(h, total)
    );

  return h.div
    .attr("data-testid", "changed-files-card")
    .attr("data-changed-files-turn", String(input.turn))
    .attr("data-changed-files-state", input.expanded ? "tree" : "summary")
    .class(
      "mt-(--space-3) w-full min-w-0 max-w-full overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-sunken"
    )
    .children(
      h.div
        .attr("data-changed-files-header", "")
        .class(
          `flex min-w-0 items-center justify-between gap-(--space-2) p-(--space-1) ${input.expanded ? "border-b border-stroke-1" : ""}`
        )
        .children(summary, DIFF_PANEL_ENABLED && openDiffButton(h, input)),
      input.expanded && filesBody(h, input, bodyId)
    );
};
