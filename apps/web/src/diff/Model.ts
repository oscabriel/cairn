import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const DiffScope = Schema.Literals(["turn", "full"]);

export type DiffScope = typeof DiffScope.Type;

export const DiffTarget = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
});

export type DiffTarget = typeof DiffTarget.Type;

export const DiffOpening = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  path: Schema.Option(Schema.String),
});

export type DiffOpening = typeof DiffOpening.Type;

export const DiffLoad = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: { patch: Schema.String },
  Failed: { message: Schema.String },
});

export type DiffLoad = typeof DiffLoad.Type;

export const DiffPanelProps = Schema.Struct({
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  path: Schema.Option(Schema.String),
  ignoreWhitespace: Schema.Boolean,
});

export type DiffPanelProps = typeof DiffPanelProps.Type;

export const DiffPanelModel = Schema.Struct({
  opened: DiffOpening,
  scope: DiffScope,
  ignoreWhitespace: Schema.Boolean,
  selectedPath: Schema.Option(Schema.String),
  load: DiffLoad,
  version: Schema.Int,
  highlightedLanguages: Schema.Array(Schema.String),
  highlightedCode: Schema.Int,
});

export type DiffPanelModel = typeof DiffPanelModel.Type;

export const openingOf = (props: DiffPanelProps): DiffOpening => ({
  threadId: props.threadId,
  turn: props.turn,
  scope: props.scope,
  path: props.path,
});

export const sameOpening = (left: DiffOpening, right: DiffOpening): boolean =>
  left.threadId === right.threadId &&
  left.turn === right.turn &&
  left.scope === right.scope &&
  Option.getOrNull(left.path) === Option.getOrNull(right.path);

export const DiffPanelState = Schema.Struct({
  opening: Schema.Option(DiffOpening),
  ignoreWhitespace: Schema.Boolean,
});

export type DiffPanelState = typeof DiffPanelState.Type;

export const closedDiffPanel: DiffPanelState = {
  opening: Option.none(),
  ignoreWhitespace: false,
};

export const isOpen = (state: DiffPanelState): boolean =>
  Option.isSome(state.opening);

export const openDiff = (
  state: DiffPanelState,
  threadId: ThreadId,
  turn: number,
  path: Option.Option<string>
): DiffPanelState => ({
  ...state,
  opening: Option.some({ threadId, turn, scope: "turn", path }),
});

export const closeDiff = (state: DiffPanelState): DiffPanelState => ({
  ...state,
  opening: Option.none(),
});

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

export const panelPropsOf = (
  state: DiffPanelState,
  opening: DiffOpening
): DiffPanelProps => ({ ...opening, ignoreWhitespace: state.ignoreWhitespace });
