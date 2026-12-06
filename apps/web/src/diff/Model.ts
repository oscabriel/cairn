// The diff panel's state, in two parts. The thread page holds `DiffPanelState`: whether the panel
// is open and at what (the thread, the turn, the scope it opened in and the file to show), and the
// whitespace switch, which outlives a closed panel. `DiffPanelComponent` (`View.ts`) takes that
// opening as its props and holds the rest: the scope the user switched to, the file they picked,
// the patch as the brain sent it, and the code grammars loaded so far. Parsed files are derived in
// the view, once per patch.

import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

/** One turn alone (`diff.turn` from the turn before), or the thread's baseline to it (`diff.full`). */
export const DiffScope = Schema.Literals(["turn", "full"]);

export type DiffScope = typeof DiffScope.Type;

/** The thread and the turn the panel shows. */
export const DiffTarget = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
});

export type DiffTarget = typeof DiffTarget.Type;

/** What the panel opened at: a turn of a thread, in a scope, at a file when one is named. */
export const DiffOpening = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  /** The file to scroll to and mark in the file list. */
  path: Schema.Option(Schema.String),
});

export type DiffOpening = typeof DiffOpening.Type;

/** Where the patch is. */
export const DiffLoad = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: { patch: Schema.String },
  Failed: { message: Schema.String },
});

export type DiffLoad = typeof DiffLoad.Type;

/** What the thread page passes the panel: where it opened, and the whitespace switch. */
export const DiffPanelProps = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  path: Schema.Option(Schema.String),
  ignoreWhitespace: Schema.Boolean,
});

export type DiffPanelProps = typeof DiffPanelProps.Type;

/** The panel's Model. */
export const DiffPanelModel = Schema.Struct({
  /** The opening the panel last fetched for; props naming another start it over. */
  opened: DiffOpening,
  scope: DiffScope,
  ignoreWhitespace: Schema.Boolean,
  /** The file to scroll to and mark in the file list. */
  selectedPath: Schema.Option(Schema.String),
  load: DiffLoad,
  /** Bumped by every request; an answer for an older one is dropped. */
  version: Schema.Int,
  highlightedLanguages: Schema.Array(Schema.String),
  /** Counts slices of long files tokenized off the render; file views compare it, so they redraw. */
  highlightedCode: Schema.Int,
});

export type DiffPanelModel = typeof DiffPanelModel.Type;

/** The opening `props` name. */
export const openingOf = (props: DiffPanelProps): DiffOpening => ({
  threadId: props.threadId,
  turn: props.turn,
  scope: props.scope,
  path: props.path,
});

/** Whether two openings are the same. */
export const sameOpening = (left: DiffOpening, right: DiffOpening): boolean =>
  left.threadId === right.threadId &&
  left.turn === right.turn &&
  left.scope === right.scope &&
  Option.getOrNull(left.path) === Option.getOrNull(right.path);

/** What the thread page holds of the panel: where it is open, if it is, and the whitespace switch. */
export const DiffPanelState = Schema.Struct({
  opening: Schema.Option(DiffOpening),
  ignoreWhitespace: Schema.Boolean,
});

export type DiffPanelState = typeof DiffPanelState.Type;

/** A closed panel. */
export const closedDiffPanel: DiffPanelState = {
  opening: Option.none(),
  ignoreWhitespace: false,
};

/** True while the panel is open. */
export const isOpen = (state: DiffPanelState): boolean =>
  Option.isSome(state.opening);

/** Opens the panel at `turn` of `threadId` alone, at `path` when one is given (a changed-files card's ask). */
export const openDiff = (
  state: DiffPanelState,
  threadId: ThreadId,
  turn: number,
  path: Option.Option<string>
): DiffPanelState => ({
  ...state,
  opening: Option.some({ threadId, turn, scope: "turn", path }),
});

/** Closes the panel, keeping the whitespace switch. */
export const closeDiff = (state: DiffPanelState): DiffPanelState => ({
  ...state,
  opening: Option.none(),
});

/**
 * The header's toggle: closes an open panel, or opens the thread's whole diff (baseline to its
 * newest checkpointed turn, `target`).
 */
export const toggleDiff = (
  state: DiffPanelState,
  target: DiffTarget
): DiffPanelState =>
  isOpen(state)
    ? closeDiff(state)
    : {
        ...state,
        opening: Option.some({
          threadId: target.threadId,
          turn: target.turn,
          scope: "full",
          path: Option.none(),
        }),
      };

/** The panel's props while `state` is open at `opening`. */
export const panelPropsOf = (
  state: DiffPanelState,
  opening: DiffOpening
): DiffPanelProps => ({ ...opening, ignoreWhitespace: state.ignoreWhitespace });
