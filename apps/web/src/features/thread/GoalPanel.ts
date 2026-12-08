import type { CriterionRecord } from "@cairn/domain/aggregates/Goal";
import { CriterionId, ThreadId } from "@cairn/domain/Ids";
import type { Verdict } from "@cairn/domain/Types";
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
import { commandFailureText } from "../Describe.ts";

export const GoalPanelMessage = UiSchema.TaggedEnum({
  ClickedMark: { criterionId: CriterionId, ok: Schema.Boolean },
  SucceededMark: {},
  FailedMark: { reason: Schema.String },
});

export type GoalPanelMessage = typeof GoalPanelMessage.Type;

export const GoalPanelProps = Schema.Struct({ threadId: ThreadId });

export const GoalPanelModel = Schema.Struct({
  marking: Schema.Option(CriterionId),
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
  busy: boolean
) => {
  const isUserJudged = criterion.spec.judge._tag === "user";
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
      "flex flex-col gap-(--space-2) rounded-(--radius-small) border border-stroke-1 bg-surface-raised p-(--space-3)"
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

export const GoalPanelNoDeps = GoalPanelDef.make({
  init: () => ({ marking: Option.none(), error: Option.none() }),
  update: {
    ClickedMark: handleMark,
    SucceededMark: ($) => $.evolve({ marking: Option.none() }),
    FailedMark: ($, { reason }) =>
      $.evolve({ marking: Option.none(), error: Option.some(reason) }),
  },
  view: (h, model) => {
    const busy = h.isRunning(CairnUi.MarkUserCriterion);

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
            if (
              Option.isNone(value.state) ||
              value.state.value.goal._tag === "Unbound"
            ) {
              return h.p
                .class("text-ink-3")
                .children("This thread has no goal yet.");
            }

            const { goal, tally } = value.state.value;

            return h.div.class("flex flex-col gap-(--space-3)").children(
              h.p.class("text-ink-1", WEIGHT_STRONG).children(goal.objective),
              h.p
                .attr("data-slot", "goal-tally")
                .class("text-ink-2 tabular-nums", TYPE.small)
                .children(
                  `${String(tally.met)} of ${String(tally.total)} met`,
                  tally.notMet > 0 ? `, ${String(tally.notMet)} not met` : ""
                ),
              h.ul
                .attr("aria-label", "Criteria")
                .class("flex flex-col gap-(--space-2)")
                .children(
                  goal.criteria.map((criterion) =>
                    criterionRow(h, criterion, model, busy)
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
