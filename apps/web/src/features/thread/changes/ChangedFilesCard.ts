import {
  CapturedCheckpoint,
  CheckpointTurn,
} from "@cairn/domain/aggregates/Checkpoint";
import type { ChangedFile } from "@cairn/domain/aggregates/Checkpoint";
import { ThreadId } from "@cairn/domain/Ids";
import type {
  ChangedFiles,
  CheckpointLine,
} from "@cairn/domain/views/ChangedFilesView";
import { Effect, Option, Random, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FOCUS_RING,
  FOCUS_RING_INSET,
  MEASURED,
  TYPE,
} from "../../../kit/Classes.ts";
import { Icon } from "../../../kit/Icons.ts";
import type { ChangedEntry } from "../../../queries/ChangesWire.ts";
import { PanelRequest, PanelTab, RequestPanel } from "../PanelRequests.ts";
import { diffTreeOf, diffTreeRows, statOf, totalStatOf } from "./DiffTree.ts";
import type { DiffStat, DiffTreeNode } from "./DiffTree.ts";

export const CARD_FILES_SHOWN = 8;

export const THREAD_SCOPE = "thread";

export const runScopeOf = (turn: CheckpointTurn): string =>
  `run:${String(turn)}`;

export const entryOf = (file: ChangedFile): ChangedEntry => ({
  path: file.path,
  kind:
    Option.isNone(file.added) && Option.isNone(file.removed)
      ? "binary"
      : "text",
  added: file.added,
  removed: file.removed,
});

export const ChangedFilesCardProps = Schema.Struct({
  threadId: ThreadId,
  turn: CheckpointTurn,
  capture: CapturedCheckpoint,
});

export type ChangedFilesCardProps = typeof ChangedFilesCardProps.Type;

export const ChangedFilesCardModel = Schema.Struct({
  collapsedFolders: Schema.Array(Schema.String),
  showAll: Schema.Boolean,
});

export type ChangedFilesCardModel = typeof ChangedFilesCardModel.Type;

export const ChangedFilesCardMessage = UiSchema.TaggedEnum({
  OpenedFile: { turn: CheckpointTurn, path: Schema.String },
  OpenedRun: { turn: CheckpointTurn },
  OpenedThread: {},
  ToggledFolder: { path: Schema.String },
  ToggledAll: {},
  Minted: {
    scope: Schema.String,
    path: Schema.Option(Schema.String),
    request: Schema.String,
  },
});

export type ChangedFilesCardMessage = typeof ChangedFilesCardMessage.Type;

export const MintChangesRequest = Command.make(
  "MintChangesRequest",
  {
    args: { scope: Schema.String, path: Schema.Option(Schema.String) },
  },
  ({ path, scope }) =>
    Effect.map(Random.nextInt, (request) =>
      ChangedFilesCardMessage.Minted({
        scope,
        path,
        request: String(request),
      })
    )
);

type H = Html.H<ChangedFilesCardMessage>;

const QUIET_BUTTON = classNames(
  "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 text-ink-2 hover:bg-select-1 hover:text-ink-1",
  TYPE.small,
  FOCUS_RING
);

const ROW = classNames(
  "flex w-full cursor-pointer items-center gap-(--space-1-5) py-1 pe-(--space-3) text-start hover:bg-select-1",
  TYPE.small,
  FOCUS_RING_INSET
);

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

const treeRow = (
  h: H,
  model: ChangedFilesCardModel,
  turn: CheckpointTurn,
  node: DiffTreeNode,
  depth: number
) => {
  const indent = {
    "padding-inline-start": `${String(0.5 + depth * 0.875)}rem`,
  };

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
        .class(ROW, "text-ink-2")
        .on("click", ChangedFilesCardMessage.ToggledFolder({ path: node.path }))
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
        "aria-label": `Show the changes to ${node.path} in run ${String(turn)}`,
        "data-slot": "changed-files-file",
      })
      .style(indent)
      .class(ROW, "text-ink-1")
      .on(
        "click",
        ChangedFilesCardMessage.OpenedFile({ turn, path: node.path })
      )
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

const filesWord = (count: number): string =>
  `${String(count)} ${count === 1 ? "file" : "files"}`;

const header = (
  h: H,
  turn: CheckpointTurn,
  count: number,
  entries: ReadonlyArray<ChangedEntry>
) =>
  h.div
    .attr("data-slot", "changed-files-header")
    .class(
      "flex flex-wrap items-center gap-x-(--space-2) gap-y-(--space-1) px-(--space-2) py-(--space-1-5)"
    )
    .children(
      h.span
        .class("shrink-0 text-ink-3")
        .children(Icon(h, "FileDiff", "small")),
      h.p
        .attr("data-slot", "changed-files-title")
        .class("min-w-0 text-ink-2", TYPE.small)
        .children(
          `${filesWord(count)} changed in the folder during run ${String(turn)}`
        ),
      statView(h, totalStatOf(entries)),
      h.div
        .class("ms-auto flex shrink-0 items-center gap-(--space-1)")
        .children(
          h.button
            .attrs({ type: "button", "data-slot": "changed-files-run" })
            .class(QUIET_BUTTON)
            .on("click", ChangedFilesCardMessage.OpenedRun({ turn }))
            .children("View diff"),
          h.button
            .attrs({ type: "button", "data-slot": "changed-files-thread" })
            .class(QUIET_BUTTON)
            .on("click", ChangedFilesCardMessage.OpenedThread())
            .children("Whole thread")
        )
    );

const cardView = (
  h: H,
  model: ChangedFilesCardModel,
  { capture, turn }: ChangedFilesCardProps
) => {
  const entries = capture.files.map(entryOf);
  const count = entries.length + capture.omittedFiles;
  const folded = entries.length > CARD_FILES_SHOWN && !model.showAll;
  const nodes = diffTreeOf(entries);

  return h.section
    .attrs({
      "data-slot": "changed-files-card",
      "data-turn": String(turn),
      "aria-label": `Files changed in run ${String(turn)}`,
    })
    .class(
      "mb-(--space-3) min-w-0 overflow-hidden rounded-(--radius-medium) border border-stroke-1"
    )
    .children(
      header(h, turn, count, entries),
      !folded &&
        h.ul
          .attr("data-slot", "changed-files-tree")
          .class("border-t border-stroke-1 py-(--space-1)")
          .children(
            diffTreeRows(nodes, new Set(model.collapsedFolders)).map(
              ({ depth, node }) => treeRow(h, model, turn, node, depth)
            )
          ),
      entries.length > CARD_FILES_SHOWN &&
        h.button
          .attrs({
            type: "button",
            "aria-expanded": folded ? "false" : "true",
            "data-slot": "changed-files-toggle",
          })
          .class(
            classNames(
              "flex w-full cursor-pointer items-center gap-1 border-t border-stroke-1 px-(--space-2) py-1 text-start text-ink-3 hover:bg-select-1 hover:text-ink-1",
              TYPE.small,
              FOCUS_RING_INSET
            )
          )
          .on("click", ChangedFilesCardMessage.ToggledAll())
          .children(
            Icon(h, folded ? "ChevronRight" : "ChevronDown", "small"),
            folded ? `Show the ${filesWord(entries.length)}` : "Hide the files"
          ),
      capture.omittedFiles > 0 &&
        h.p
          .attr("data-slot", "changed-files-omitted")
          .class(
            "border-t border-stroke-1 px-(--space-2) py-1 text-ink-3",
            TYPE.micro
          )
          .children(
            `${String(capture.omittedFiles)} more ${capture.omittedFiles === 1 ? "file" : "files"} not listed.`
          )
    );
};

const toggledIn = (paths: ReadonlyArray<string>, path: string) =>
  paths.includes(path)
    ? paths.filter((held) => held !== path)
    : [...paths, path];

const opened = (scope: string, path: Option.Option<string>) =>
  MintChangesRequest.make({ scope, path });

export const ChangedFilesCardNoDeps = Html.component({
  name: "ChangedFilesCard",
  props: ChangedFilesCardProps,
  model: ChangedFilesCardModel,
  message: ChangedFilesCardMessage,
}).make({
  init: () => ({ collapsedFolders: [], showAll: false }),
  update: {
    OpenedFile: ($, { path, turn }) =>
      $.run(opened(runScopeOf(turn), Option.some(path))),
    OpenedRun: ($, { turn }) => $.run(opened(runScopeOf(turn), Option.none())),
    OpenedThread: ($) => $.run(opened(THREAD_SCOPE, Option.none())),
    ToggledFolder: ($, { path }) =>
      $.evolve({ collapsedFolders: (paths) => toggledIn(paths, path) }),
    ToggledAll: ($) => $.evolve({ showAll: !$.model.showAll }),
    Minted: ($, { path, request, scope }) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.Open({
            tab: PanelTab.Changes({
              focus: Option.some({ scope, path, request }),
              owner: Option.none(),
            }),
          }),
        })
      ),
  },
  view: (h, model) => cardView(h, model, h.props),
});

export const changedFilesHeight = (capture: CapturedCheckpoint): number => {
  const entries = capture.files.map(entryOf);
  const rows =
    entries.length > CARD_FILES_SHOWN
      ? 1
      : diffTreeRows(diffTreeOf(entries), new Set()).length;

  return 56 + rows * 28 + (capture.omittedFiles > 0 ? 28 : 0);
};

export const checkpointsOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ChangedFiles> },
    unknown
  >
): ReadonlyArray<CheckpointLine> =>
  AsyncResult.isSuccess(result)
    ? Option.match(result.value.state, {
        onNone: () => [],
        onSome: ({ turns }) => turns,
      })
    : [];

export const changedFilesCard = <Msg>(
  h: Html.H<Msg>,
  threadId: ThreadId,
  turn: CheckpointTurn,
  capture: CapturedCheckpoint
) =>
  ChangedFilesCardNoDeps(h, {
    key: `${threadId}:${String(turn)}`,
    props: { threadId, turn, capture },
  });

export const changedFilesFrame = <Msg>(
  h: Html.H<Msg>,
  capture: CapturedCheckpoint
) =>
  h.div
    .attr("data-slot", "changed-files-frame")
    .class("mb-(--space-3) rounded-(--radius-medium) bg-surface-sunken")
    .style({ height: `${String(changedFilesHeight(capture))}px` });
