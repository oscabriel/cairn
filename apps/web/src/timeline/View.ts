// The transcript (plan look track L7): classic's transcript, with the rows (`RowView.ts`), the
// subagent groups and the way back in place (6C), and the scroll-to-end pill in the Stone look. The
// list is classic's measured list (ADR 0041): every row is measured before it counts, the end is
// followed within 1 px, and the reader's place holds through changes above it. Each row is an
// `h.lazy` view over reference-stable arguments, keyed by its thread, its place (the list, or the
// off-screen measuring box) and its id, so streaming one row redraws no other and a row and its
// off-screen copy never share a drawing.

import { historyCursor } from "@cairn/client-logic/ThreadView";
import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import { FEEDBACK_MOTION, FOCUS_RING, HIT_TARGET } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { ArrowDown } from "../ui/Phosphor.ts";
import { measuredList } from "./list/View.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { isFollowingEnd, isQueuedPrompt, promptKey } from "./Model.ts";
import type { RowContext } from "./RowContext.ts";
import { estimatedHeightOf, transcriptOf, withPendingSends } from "./Rows.ts";
import type { ListItem, Transcript } from "./Rows.ts";
import { rowView } from "./RowView.ts";
import { withSubagentItems } from "./Subagents.ts";
import type { SubagentShells } from "./Subagents.ts";

/**
 * What the thread page passes: its view of the thread, the thread's working directory, and the
 * shell rows its subagent rows read.
 */
export interface ViewInputs {
  readonly state: Option.Option<ThreadViewState>;
  readonly workspaceRoot: Option.Option<string>;
  readonly subagents: Option.Option<SubagentShells>;
}

type H = Html.H<Message>;

type RowPosition = "list" | "offScreen";

/**
 * One row, drawn again only when an argument changes. `key` comes first: `h.lazy` tells calls
 * apart by it, so it names the thread, the place the row is drawn and the row.
 */
const renderRow = (
  h: H,
  _key: string,
  item: ListItem,
  threadId: string,
  workspaceRoot: string,
  highlightedLanguages: ReadonlyArray<string>,
  highlightedCode: number,
  copiedRowId: Option.Option<string>,
  expanded: boolean,
  retryPrompt: RowContext["retryPrompt"],
  history: RowContext["history"],
  cursor: RowContext["historyCursor"],
  subagents: RowContext["subagents"]
) =>
  rowView(h, item, {
    threadId,
    workspaceRoot:
      workspaceRoot === "" ? Option.none() : Option.some(workspaceRoot),
    highlightedLanguages,
    highlightedCode,
    copiedRowId,
    expanded,
    retryPrompt,
    history,
    historyCursor: cursor,
    subagents,
  });

/** The copy feedback only for the row it belongs to, so other rows keep their lazy views. */
const copiedFor = (
  copied: Option.Option<string>,
  rowId: string
): Option.Option<string> =>
  Option.filter(copied, (id) => id === rowId || id.startsWith(`${rowId}:`));

const NO_COPY: Option.Option<string> = Option.none();

const NO_PROMPT: RowContext["retryPrompt"] = Option.none();

const NO_CURSOR: RowContext["historyCursor"] = Option.none();

const NO_SHELLS: RowContext["subagents"] = Option.none();

/** The first row's top space: the user message's bottom gap, which rows keep between them. */
const FIRST_ROW_CLASS = "min-w-0 pt-(--space-4)";

const itemView = (
  h: H,
  model: Model,
  threadId: string,
  inputs: ViewInputs,
  transcript: Transcript,
  item: ListItem,
  position: RowPosition
) => {
  const copied = copiedFor(model.copiedRowId, item.id);

  // A turn whose Retry already went out, here or waiting in the shared outbox, shows no second Retry.
  const prompt =
    item.kind === "error" &&
    !Option.contains(model.ui.retriedTurnId, item.entry.turnId)
      ? Option.filter(
          Option.fromUndefinedOr(transcript.prompts.get(item.entry.turnId)),
          (message) =>
            !isQueuedPrompt(
              model.queuedSends,
              promptKey(
                message.text,
                message.attachments.map(({ id }) => id),
                message.skills
              )
            )
        )
      : NO_PROMPT;

  const cursor =
    item.kind === "history"
      ? Option.flatMap(inputs.state, historyCursor)
      : NO_CURSOR;

  const row = h.lazy(
    renderRow,
    `${position}:${threadId}:${item.id}`,
    item,
    threadId,
    Option.getOrElse(inputs.workspaceRoot, () => ""),
    model.highlightedLanguages,
    model.highlightedCode,
    Option.isSome(copied) ? copied : NO_COPY,
    model.ui.expandedUserMessageIds.includes(item.id) ||
      model.ui.expandedChangedFilesIds.includes(item.id),
    prompt,
    item.kind === "history" ? model.history : "idle",
    cursor,
    // Only the subagent items read the shell, so a shell change redraws no other row.
    item.kind === "subagents" || item.kind === "parent-link"
      ? inputs.subagents
      : NO_SHELLS
  );

  // The first row clears the header by the gap the rows keep between them (the user's phone
  // notes): its own top space, drawn in the list and in the off-screen copy alike, so the row is
  // measured at the height it shows.
  return transcript.items[0] === item
    ? h.div.class(FIRST_ROW_CLASS).children(row)
    : row;
};

/** Each derived transcript with its subagent items, so the same transcript keeps one copy. */
const withItems = new WeakMap<
  Transcript,
  { readonly items: ReadonlyArray<ListItem>; readonly transcript: Transcript }
>();

const withSubagents = (
  transcript: Transcript,
  state: ViewInputs["state"],
  model: Model
): Transcript => {
  const items = withSubagentItems(transcript.items, state, model.ui);

  if (items === transcript.items) {
    return transcript;
  }

  const known = withItems.get(transcript);

  if (known?.items === items) {
    return known.transcript;
  }

  const placed: Transcript = { ...transcript, items };

  withItems.set(transcript, { items, transcript: placed });

  return placed;
};

const PILL_CLASS = classNames(
  "inline-flex size-8 cursor-pointer items-center justify-center rounded-(--radius-small) border border-stroke-2 bg-surface-overlay text-ink-1 hover:bg-select-2 [&_svg]:size-4",
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

/** The scroll-to-end pill, shown once the list stops following its end (after 150 ms). */
const pill = (h: H, visible: boolean) =>
  h.div
    .class(
      "pointer-events-none absolute inset-x-0 bottom-(--space-3) flex justify-center transition-opacity delay-150 duration-200",
      visible ? "opacity-100" : "opacity-0 delay-0"
    )
    .children(
      h.button
        .attr("type", "button")
        .attr("aria-label", "Scroll to the end")
        .attr("data-testid", "scroll-to-end")
        .attr("data-visible", visible ? "true" : "false")
        .disabled(!visible)
        .on("click", Message.ClickedScrollToEnd())
        .class(visible && "pointer-events-auto", PILL_CLASS)
        .children(icon(h, ArrowDown, "arrow-down", ""))
    );

/** Wraps the list's own messages in the transcript's. */
const fromList = Message.GotListMessage;

const TIMELINE_STYLE: Html.Style = { "--chat-timeline-gutter": "6px" };

/** The transcript: the measured list of rows and the scroll-to-end pill. */
export const view = (h: H, model: Model, inputs: ViewInputs) => {
  const threadId = Option.getOrElse(model.threadId, () => "");

  const derived = transcriptOf(
    threadId,
    inputs.state,
    model.ui,
    inputs.workspaceRoot
  );

  // The sends still in the outbox come last, as pending rows, until the brain has them.
  const transcript: Transcript = withPendingSends(
    Option.isSome(inputs.subagents)
      ? withSubagents(derived, inputs.state, model)
      : derived,
    model.queuedSends
  );

  const expandedRows = new Set([
    ...model.ui.expandedUserMessageIds,
    ...model.ui.expandedChangedFilesIds,
  ]);

  const following = isFollowingEnd(model) || transcript.items.length === 0;

  return h.div
    .attr("data-testid", "timeline")
    .attr("data-rows", String(transcript.items.length))
    .attr("data-following", isFollowingEnd(model) ? "true" : "false")
    .attr("data-chat-canvas", "true")
    .style(TIMELINE_STYLE)
    .class("relative flex min-h-0 flex-1 flex-col")
    .children(
      measuredList(h, model.ui.list, {
        items: transcript.items,
        itemToKey: (item) => item.id,
        itemToView: (item) =>
          itemView(h, model, threadId, inputs, transcript, item, "list"),
        itemToOffScreenView: (item) =>
          itemView(h, model, threadId, inputs, transcript, item, "offScreen"),
        itemToEstimatedHeightPx: (item) =>
          estimatedHeightOf(item, expandedRows),
        // Each row is a grid of one implicit column, which grows to its row's min-content (a long
        // unbroken path, a wide code block), and the list's inline `overflow: auto` beats a class:
        // the column is held to the list's width and sideways scroll is shut, so a wide row cuts or
        // scrolls inside itself and never moves the transcript (the phone run).
        className:
          "messages-timeline-scroll min-h-0 [scrollbar-gutter:stable_both-edges] flex-1 overflow-x-hidden! overscroll-y-contain [&>*]:grid-cols-[minmax(0,1fr)]",
        attributes: { "data-testid": "timeline-scroll" },
        toMessage: (message) => fromList({ message }),
      }),
      pill(h, !following)
    );
};
