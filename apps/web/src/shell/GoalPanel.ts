// The goal on a thread (plan wave 6, 6H; surfaces note S1; ADR 0026): a goal is a thread with
// criteria, the project thread first among them. The chat header's goal chip counts its criteria as
// the thread's `cairn.goal` records them ("2 of 4 met"), and opens the goal panel: the objective,
// the progress line (client-logic `GoalProgress.ts`), then each criterion with its state as mark
// and word, the judge that decides it, the verdict's evidence, and, on a criterion the user judges,
// Met and Not met, which send `goal.mark`.
//
// Nothing here decides a criterion: a state comes only from the verdict writer's record (a command
// run, a model of another family, or the user's own mark through `goal.mark`), read from the goal
// document the thread stream carries. A mark on its way shows its button busy, never the state it
// asks for.
//
// The Stone look, as the work panel draws it: colour only on the status marks; on the sheet,
// beside the chat column from `lg`, a modal sheet over a scrim below (a dialog), rows at least
// 44 px on a coarse pointer. Its own chunk: the shell loads `GoalPanel` with `Component.lazy`
// (`Layout.ts`), and it hands every Message back to the shell.

import {
  criterionStateLabel,
  evidenceLines,
  judgeChip,
  judgeWarning,
} from "@cairn/client-logic/GoalProgress";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { Criterion } from "@cairn/protocol/Policy";
import { Option, Predicate, Schema } from "effect";
import { Html } from "effect/ui/html";

import { button, buttonClass, buttonDefaults } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import { TYPE, WEIGHT_MEDIUM } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph } from "../ui/Glyph.ts";
import { Check, X } from "../ui/Phosphor.ts";
import { modalSheet, sheetDefaults, sideColumn } from "../ui/Sheet.ts";
import type { SheetConfig } from "../ui/Sheet.ts";
import { GOAL_PANEL_ID, stateMark } from "./Goal.ts";
import type { GoalInputs, GoalViewInputs } from "./Goal.ts";
import { Message } from "./Message.ts";
import { GoalPanelState } from "./Model.ts";

type H = Html.H<Message>;

// ---------------------------------------------------------------------------------------------
// Pieces

const small = (h: H, text: string, slot: string) =>
  h.span
    .attr("data-slot", slot)
    .class(classNames("min-w-0 text-ink-3", TYPE.small))
    .children(text);

/** Met and Not met on a criterion the user judges; the one its verdict holds is pressed. */
const markButtons = (
  h: H,
  threadId: ThreadId,
  criterion: Criterion,
  isMarking: boolean
) => {
  const said = Option.map(
    Option.fromNullOr(criterion.verdict),
    (verdict) => verdict.ok
  );

  const markButton = (ok: boolean, label: string, icon: Child<Message>) =>
    button(
      h,
      {
        ...buttonDefaults<Message>(),
        size: "small",
        isBusy: isMarking,
        isPressed: Option.some(Option.contains(said, ok)),
        ariaLabel: Option.some(`${label}: ${criterion.text}`),
        onClick: Option.some(
          Message.ClickedMarkCriterion({
            threadId,
            criterionId: criterion.id,
            ok,
          })
        ),
        attributes: {
          "data-testid": ok ? "goal-mark-met" : "goal-mark-not-met",
        },
      },
      [icon, label]
    );

  return h.div
    .attr("data-slot", "goal-marks")
    .class("flex flex-wrap items-center gap-(--space-2)")
    .children(
      markButton(true, "Met", glyph(h, Check, "check", "small")),
      markButton(false, "Not met", glyph(h, X, "x", "small"))
    );
};

/** The verdict's evidence: who decided and how, the command's exit and output, the model's reply. */
const evidence = (h: H, criterion: Criterion) =>
  Option.match(Option.fromNullOr(criterion.verdict), {
    onNone: () => null,
    onSome: (verdict) =>
      h.div
        .attr("data-testid", "goal-evidence")
        .class(
          classNames(
            "max-h-32 min-w-0 overflow-y-auto whitespace-pre-wrap break-words rounded-(--radius-small) border border-stroke-1 bg-surface-raised px-(--space-2) py-(--space-1) text-ink-2",
            TYPE.small
          )
        )
        .children(evidenceLines(verdict).map((line) => h.div.children(line))),
  });

const criterionRow = (
  h: H,
  threadId: ThreadId,
  criterion: Criterion,
  panel: GoalPanelState
) => {
  const label = criterionStateLabel(criterion.state);
  const warning = judgeWarning(criterion.judge);

  return h.li
    .attr("data-testid", "goal-criterion")
    .attr("data-criterion-id", criterion.id)
    .attr("data-state", criterion.state)
    .attr("data-judge", criterion.judge.kind)
    .class(
      "flex min-w-0 flex-col gap-(--space-1-5) border-b border-stroke-1 px-(--space-2) py-(--space-2) last:border-b-0"
    )
    .children(
      h.div.class("flex min-h-7 min-w-0 items-start gap-(--space-2)").children(
        stateMark(h, criterion.state),
        h.span
          .attr("data-slot", "goal-criterion-text")
          .class(
            classNames(
              "min-w-0 flex-1 break-words text-ink-1",
              TYPE.ui,
              WEIGHT_MEDIUM
            )
          )
          .children(criterion.text),
        h.span
          .attr("data-slot", "goal-criterion-state")
          .class(
            classNames("shrink-0 whitespace-nowrap text-ink-2", TYPE.small)
          )
          .children(label.word)
      ),
      h.div
        .class("flex min-w-0 flex-col gap-(--space-1) ps-(--space-6)")
        .children(
          small(h, `Judged by ${judgeChip(criterion.judge)}`, "goal-judge"),
          Option.match(warning, {
            onNone: () => null,
            onSome: (text) => small(h, text, "goal-judge-warning"),
          }),
          evidence(h, criterion),
          criterion.judge.kind === "user"
            ? markButtons(
                h,
                threadId,
                criterion,
                panel.marking.includes(criterion.id)
              )
            : null
        )
    );
};

const failureLine = (h: H, failure: string) =>
  h.div
    .attr("data-testid", "goal-failure")
    .attr("role", "alert")
    .class(
      classNames(
        "flex min-w-0 items-start gap-(--space-2) rounded-(--radius-small) border border-stroke-1 px-(--space-2) py-(--space-1-5) text-ink-1",
        TYPE.small
      )
    )
    .children(
      stateMark(h, "failed"),
      h.span.class("min-w-0 flex-1").children(failure),
      h.button
        .attr("type", "button")
        .on("click", Message.ClickedDismissGoalFailure())
        .class(buttonClass("ghost", "small"))
        .children("Dismiss")
    );

// ---------------------------------------------------------------------------------------------
// The panel

/**
 * The goal panel for `inputs`, on the sheet as the work panel is: under `lg` a modal sheet over a
 * scrim, from `lg` a column beside the chat.
 */
export const goalPanel = (
  h: H,
  panel: GoalPanelState,
  inputs: GoalInputs,
  isWide: boolean
) => {
  const { threadId, goal, progress } = inputs;

  const config: SheetConfig<Message> = {
    ...sheetDefaults<Message>(GOAL_PANEL_ID, "Goal"),
    layout: "list",
    closeLabel: "Close the goal panel",
    attributes: { "data-testid": "goal-panel" },
    scrimAttributes: { "data-testid": "goal-scrim" },
    closeAttributes: { "data-testid": "goal-close" },
  };

  const body = [
    Option.match(panel.failure, {
      onNone: () => null,
      onSome: (failure) => failureLine(h, failure),
    }),
    goal.objective === ""
      ? null
      : h.p
          .attr("data-testid", "goal-objective")
          .class(
            classNames(
              "min-w-0 break-words px-(--space-2) text-ink-1",
              TYPE.body
            )
          )
          .children(goal.objective),
    h.p
      .attr("data-testid", "goal-progress")
      .class(classNames("min-w-0 px-(--space-2) text-ink-2", TYPE.small))
      .children(progress.line),
    h.ul
      .attr("data-testid", "goal-criteria")
      .attr("aria-label", "Criteria")
      .class(
        "flex min-w-0 flex-col rounded-(--radius-medium) border border-stroke-1 bg-surface-raised"
      )
      .children(
        ...goal.criteria.map((criterion) =>
          criterionRow(h, threadId, criterion, panel)
        )
      ),
  ];

  return isWide
    ? sideColumn(
        h,
        { ...config, onClose: Option.some(Message.ClickedCloseGoal()) },
        body,
        []
      )
    : modalSheet(
        h,
        { ...config, role: "dialog", onClose: Message.ClickedCloseGoal() },
        body,
        []
      );
};

/**
 * The goal panel while it is open; nothing while closed, or off a thread with criteria.
 */
export const goalPanelView = (
  h: H,
  panel: GoalPanelState,
  { inputs, isWide }: GoalViewInputs
) =>
  panel.isOpen && Option.isSome(inputs)
    ? goalPanel(h, panel, inputs.value, isWide)
    : null;

const GoalInputsSchema = Schema.declare(
  (input): input is GoalInputs =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "tally")
);

/** What the shell gives the panel: its state, the open thread's goal, and the window's width. */
export const GoalPanelProps = Schema.Struct({
  panel: GoalPanelState,
  inputs: GoalInputsSchema,
  isWide: Schema.Boolean,
});

export type GoalPanelProps = typeof GoalPanelProps.Type;

/** The panel, as its own chunk; every Message it sends goes back to the shell. */
export const GoalPanel = Html.component({
  name: "GoalPanel",
  props: GoalPanelProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => goalPanel(h, h.props.panel, h.props.inputs, h.props.isWide),
});
