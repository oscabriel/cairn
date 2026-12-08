import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { Goal, GoalState } from "../aggregates/Goal.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { NonNegativeInt } from "../Types.ts";
import { readBrainWide } from "./ReadAccess.ts";

export const GoalTally = Schema.Struct({
  met: NonNegativeInt,
  notMet: NonNegativeInt,
  total: NonNegativeInt,
});

export type GoalTally = typeof GoalTally.Type;

export const goalTally = (goal: GoalState): GoalTally =>
  goal._tag === "Bound"
    ? {
        met: goal.criteria.filter((criterion) => criterion.state === "met")
          .length,
        notMet: goal.criteria.filter(
          (criterion) => criterion.state === "not_met"
        ).length,
        total: goal.criteria.length,
      }
    : { met: 0, notMet: 0, total: 0 };

export const GoalPanel = Schema.Struct({
  goal: GoalState,
  tally: GoalTally,
});

export type GoalPanel = typeof GoalPanel.Type;

const panelOf = (goal: GoalState): GoalPanel => ({
  goal,
  tally: goalTally(goal),
});

const evolveGoal = Goal.definition.evolve;

export class GoalPanelView extends Domain.View(
  "GoalPanelView",
  {
    from: [Goal],
    key: Goal,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: GoalPanel,
    initial: {
      goal: { _tag: "Unbound" },
      tally: goalTally({ _tag: "Unbound" }),
    },
    evolve: {
      GoalBound: (panel, event, { envelope, source }) =>
        panelOf(
          evolveGoal.GoalBound(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      JudgeRunQueued: (panel, event, { envelope, source }) =>
        panelOf(
          evolveGoal.JudgeRunQueued(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      VerdictRecorded: (panel, event, { envelope, source }) =>
        panelOf(
          evolveGoal.VerdictRecorded(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
    },
  },
  {
    description:
      "A goal thread's goal panel: its objective, each criterion with its judge, state and latest verdict, the met and not met tally, and its recent judge runs.",
  }
) {}

export const GoalPanelViewLive = GoalPanelView.toLayer(
  Effect.succeed(() => readBrainWide())
);
