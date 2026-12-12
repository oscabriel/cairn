import type { BoundGoal, CriterionRecord } from "@cairn/domain/aggregates/Goal";
import { CriterionId, ThreadId } from "@cairn/domain/Ids";
import type { Verdict } from "@cairn/domain/Types";
import type {
  GoalPanel,
  GoalPanelStatus,
} from "@cairn/domain/views/GoalPanelView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import type { Status } from "../../kit/Badge.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { RecordLines } from "../../kit/Card.ts";
import { Chip } from "../../kit/Chip.ts";
import { TYPE, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { commandFailureText, spentText } from "../Describe.ts";
import { formatElapsed } from "./TimeFormat.ts";

export const GoalPanelMessage = UiSchema.TaggedEnum({
  ClickedMark: { criterionId: CriterionId, ok: Schema.Boolean },
  SucceededMark: {},
  FailedMark: { reason: Schema.String },
  ClickedPause: {},
  ClickedResume: {},
  AskedClear: {},
  CancelledClear: {},
  ConfirmedClear: {},
  SucceededLifecycle: {},
  FailedLifecycle: { reason: Schema.String },
});

export type GoalPanelMessage = typeof GoalPanelMessage.Type;

export const GoalPanelProps = Schema.Struct({ threadId: ThreadId });

export const GoalPanelModel = Schema.Struct({
  marking: Schema.Option(CriterionId),
  confirmingClear: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type GoalPanelModel = typeof GoalPanelModel.Type;

const GoalPanelDef = Html.component({
  name: "GoalPanel",
  props: GoalPanelProps,
  model: GoalPanelModel,
  message: GoalPanelMessage,
  queries: {
    goal: {
      query: CairnUi.GoalPanelView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

const handleMark = GoalPanelDef.update(
  "ClickedMark",
  ($, { criterionId, ok }) =>
    $.evolve({ marking: Option.some(criterionId), error: Option.none() }).run(
      CairnUi.MarkUserCriterion.make({
        input: {
          threadId: $.props.threadId,
          criterionId,
          ok,
          note: Option.none(),
        },
      }).pipe(
        Command.match({
          onSuccess: () => GoalPanelMessage.SucceededMark(),
          onFailure: (failure) =>
            GoalPanelMessage.FailedMark({
              reason: commandFailureText(failure),
            }),
        })
      )
    )
);

const lifecycleDone = Command.match({
  onSuccess: () => GoalPanelMessage.SucceededLifecycle(),
  onFailure: (failure: Parameters<typeof commandFailureText>[0]) =>
    GoalPanelMessage.FailedLifecycle({ reason: commandFailureText(failure) }),
});

const handlePause = GoalPanelDef.update("ClickedPause", ($) =>
  $.evolve({ error: Option.none() }).run(
    CairnUi.PauseGoal.make({ input: { threadId: $.props.threadId } }).pipe(
      lifecycleDone
    )
  )
);

const handleResume = GoalPanelDef.update("ClickedResume", ($) =>
  $.evolve({ error: Option.none() }).run(
    CairnUi.ResumeGoal.make({ input: { threadId: $.props.threadId } }).pipe(
      lifecycleDone
    )
  )
);

const handleClear = GoalPanelDef.update("ConfirmedClear", ($) =>
  $.evolve({ confirmingClear: false, error: Option.none() }).run(
    CairnUi.ClearGoal.make({ input: { threadId: $.props.threadId } }).pipe(
      lifecycleDone
    )
  )
);

const GOAL_STATUS: Readonly<Record<GoalPanelStatus, Status>> = {
  active: { tone: "accent", mark: "todo", word: "Active" },
  paused: { tone: "neutral", mark: "idle", word: "Paused" },
  met: { tone: "done", mark: "done", word: "Met" },
  cleared: { tone: "neutral", mark: "idle", word: "Cleared" },
};

export interface GoalChip {
  readonly label: string;
  readonly compact: string;
}

export const goalChipOf = (panel: GoalPanel): Option.Option<GoalChip> => {
  if (panel.goal._tag !== "Bound" || panel.status === "cleared") {
    return Option.none();
  }

  const met = String(panel.tally.met);
  const total = String(panel.tally.total);

  return Option.some(
    panel.status === "paused"
      ? { label: "Paused", compact: "Paused" }
      : { label: `${met} of ${total} met`, compact: `${met}/${total}` }
  );
};

export const replacedObjectiveOf = (panel: GoalPanel): Option.Option<string> =>
  panel.goal._tag === "Bound" && panel.status !== "cleared"
    ? Option.some(panel.goal.objective)
    : Option.none();

const STATE_STATUS: Readonly<Record<CriterionRecord["state"], Status>> = {
  pending: { tone: "neutral", mark: "todo", word: "Pending" },
  met: { tone: "done", mark: "done", word: "Met" },
  not_met: { tone: "failed", mark: "failed", word: "Not met" },
};

const evidenceLines = (
  verdict: Verdict
): ReadonlyArray<readonly [string, string]> => [
  ["Judged by", verdict.judge],
  ...Option.match(verdict.evidence.exitCode, {
    onNone: () => [],
    onSome: (code): ReadonlyArray<readonly [string, string]> => [
      ["Exit code", String(code)],
    ],
  }),
  ...Option.match(verdict.evidence.model, {
    onNone: () => [],
    onSome: (model): ReadonlyArray<readonly [string, string]> => [
      ["Model", model],
    ],
  }),
  ...Option.match(verdict.evidence.commit, {
    onNone: () => [],
    onSome: (commit): ReadonlyArray<readonly [string, string]> => [
      ["Commit", commit],
    ],
  }),
  ...Option.match(verdict.evidence.note, {
    onNone: () => [],
    onSome: (note): ReadonlyArray<readonly [string, string]> => [
      ["Note", note],
    ],
  }),
];

const criterionRow = (
  h: Html.H<GoalPanelMessage>,
  criterion: CriterionRecord,
  model: GoalPanelModel,
  busy: boolean,
  cleared: boolean
) => {
  const isUserJudged = criterion.spec.judge._tag === "user" && !cleared;
  const marking = Option.exists(
    model.marking,
    (id) => id === criterion.spec.id
  );

  return h.li
    .key(criterion.spec.id)
    .attrs({
      "data-slot": "criterion",
      "data-criterion": criterion.spec.id,
      "data-state": criterion.state,
    })
    .class(
      "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
    )
    .children(
      h.div.class("flex flex-wrap items-center gap-(--space-2)").children(
        StatusBadge(h, STATE_STATUS[criterion.state]),
        Chip(h, "neutral", {
          glyph: Option.none(),
          label: `${criterion.spec.judge._tag} judge`,
          count: Option.none(),
        })
      ),
      h.p.class("text-ink-1").children(criterion.spec.text),
      Option.isSome(criterion.verdict) &&
        RecordLines(h, evidenceLines(criterion.verdict.value)),
      Option.isSome(criterion.verdict) &&
        Option.isSome(criterion.verdict.value.evidence.outputTail) &&
        h.pre
          .class(
            "max-h-40 overflow-auto rounded-(--radius-small) bg-surface-sunken p-(--space-2) text-ink-2",
            TYPE.small
          )
          .children(criterion.verdict.value.evidence.outputTail.value),
      isUserJudged &&
        h.div
          .attr("role", "group")
          .attr("aria-label", `Judge: ${criterion.spec.text}`)
          .class("flex gap-(--space-2)")
          .children(
            Button(
              h,
              {
                ...buttonDefaults<GoalPanelMessage>(),
                size: "small",
                variant: "secondary",
                isBusy: busy && marking,
                isDisabled: busy,
                onPress: Option.some(
                  GoalPanelMessage.ClickedMark({
                    criterionId: criterion.spec.id,
                    ok: false,
                  })
                ),
              },
              ["Not met"]
            ),
            Button(
              h,
              {
                ...buttonDefaults<GoalPanelMessage>(),
                size: "small",
                variant: "primary",
                isDisabled: busy,
                onPress: Option.some(
                  GoalPanelMessage.ClickedMark({
                    criterionId: criterion.spec.id,
                    ok: true,
                  })
                ),
              },
              ["Met"]
            )
          )
    );
};

const lifecycleControls = (
  h: Html.H<GoalPanelMessage>,
  model: GoalPanelModel,
  status: GoalPanelStatus,
  busy: boolean
) => {
  if (status === "cleared") {
    return h.p
      .attr("data-slot", "goal-cleared")
      .class("text-ink-3", TYPE.small)
      .children(
        "This goal was cleared, so its judges no longer run. A goal you accept next replaces it."
      );
  }

  if (model.confirmingClear) {
    return h.div
      .attr("role", "group")
      .attr("aria-label", "Clear the goal?")
      .class("flex flex-wrap items-center gap-(--space-1)")
      .children(
        h.span
          .class("text-ink-2", TYPE.small)
          .children("Clear the goal? Its judges stop running."),
        Button(
          h,
          {
            ...buttonDefaults<GoalPanelMessage>(),
            size: "small",
            variant: "ghost",
            onPress: Option.some(GoalPanelMessage.CancelledClear()),
          },
          ["Keep"]
        ),
        Button(
          h,
          {
            ...buttonDefaults<GoalPanelMessage>(),
            size: "small",
            variant: "danger",
            isBusy: busy,
            isDisabled: busy,
            onPress: Option.some(GoalPanelMessage.ConfirmedClear()),
          },
          ["Clear now"]
        )
      );
  }

  const paused = status === "paused";

  return h.div
    .attr("role", "group")
    .attr("aria-label", "Goal actions")
    .class("flex flex-wrap gap-(--space-2)")
    .children(
      Button(
        h,
        {
          ...buttonDefaults<GoalPanelMessage>(),
          size: "small",
          variant: "secondary",
          isBusy: busy,
          isDisabled: busy,
          onPress: Option.some(
            paused
              ? GoalPanelMessage.ClickedResume()
              : GoalPanelMessage.ClickedPause()
          ),
        },
        [paused ? "Resume" : "Pause"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<GoalPanelMessage>(),
          size: "small",
          variant: "ghost",
          isDisabled: busy,
          onPress: Option.some(GoalPanelMessage.AskedClear()),
        },
        ["Clear"]
      )
    );
};

const boundPanelOf = (
  panel: GoalPanel
): Option.Option<{ readonly panel: GoalPanel; readonly goal: BoundGoal }> =>
  panel.goal._tag === "Bound"
    ? Option.some({ panel, goal: panel.goal })
    : Option.none();

const sinceBoundLines = (
  panel: GoalPanel
): ReadonlyArray<readonly [string, string]> => [
  ["Spent since bound", spentText(panel.spentSinceBound)],
  ["Runs worked since bound", formatElapsed(panel.workedMillisSinceBound)],
];

export const GoalPanelNoDeps = GoalPanelDef.make({
  init: () => ({
    marking: Option.none(),
    confirmingClear: false,
    error: Option.none(),
  }),
  update: {
    ClickedMark: handleMark,
    SucceededMark: ($) => $.evolve({ marking: Option.none() }),
    FailedMark: ($, { reason }) =>
      $.evolve({ marking: Option.none(), error: Option.some(reason) }),
    ClickedPause: handlePause,
    ClickedResume: handleResume,
    AskedClear: ($) =>
      $.evolve({ confirmingClear: true, error: Option.none() }),
    CancelledClear: ($) => $.evolve({ confirmingClear: false }),
    ConfirmedClear: handleClear,
    SucceededLifecycle: ($) => $.model,
    FailedLifecycle: ($, { reason }) =>
      $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const busy = h.isRunning(CairnUi.MarkUserCriterion);
    const changing =
      h.isRunning(CairnUi.PauseGoal) ||
      h.isRunning(CairnUi.ResumeGoal) ||
      h.isRunning(CairnUi.ClearGoal);

    return h.section
      .attrs({ "data-slot": "goal-panel", "aria-label": "Goal" })
      .class("flex flex-col gap-(--space-3)")
      .children(
        AsyncResult.match(h.queries.goal, {
          onInitial: () => h.p.class("text-ink-3").children("Loading the goal"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("text-tone-failed")
              .children("The goal could not be read."),
          onSuccess: ({ value }) => {
            const shown = Option.flatMap(value.state, boundPanelOf);

            if (Option.isNone(shown)) {
              return h.p
                .class("text-ink-3")
                .children("This thread has no goal yet.");
            }

            const { panel, goal } = shown.value;
            const { tally, status } = panel;
            const cleared = status === "cleared";

            return h.div
              .attr("data-goal-status", status)
              .class("flex flex-col gap-(--space-3)")
              .children(
                h.div
                  .class("flex flex-wrap items-center gap-(--space-2)")
                  .children(
                    h.span
                      .attr("data-slot", "goal-status")
                      .children(StatusBadge(h, GOAL_STATUS[status])),
                    h.p
                      .attr("data-slot", "goal-tally")
                      .class("text-ink-2 tabular-nums", TYPE.small)
                      .children(
                        `${String(tally.met)} of ${String(tally.total)} met`,
                        tally.notMet > 0
                          ? `, ${String(tally.notMet)} not met`
                          : ""
                      )
                  ),
                h.p
                  .class("text-ink-1 break-words", WEIGHT_STRONG)
                  .children(goal.objective),
                h.div
                  .attr("data-slot", "goal-since-bound")
                  .class("tabular-nums")
                  .children(RecordLines(h, sinceBoundLines(panel))),
                lifecycleControls(h, model, status, changing),
                h.ul
                  .attr("aria-label", "Criteria")
                  .class("flex flex-col gap-(--space-2)")
                  .children(
                    goal.criteria.map((criterion) =>
                      criterionRow(h, criterion, model, busy, cleared)
                    )
                  )
              );
          },
        }),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed")
            .children(model.error.value)
      );
  },
});
