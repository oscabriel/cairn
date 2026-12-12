import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Schema } from "effect";

import { Goal, GoalState } from "../aggregates/Goal.ts";
import { Thread } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { NonNegativeInt, NOTHING_SPENT, Spent } from "../Types.ts";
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

export const GoalPanelStatus = Schema.Literals([
  "active",
  "paused",
  "met",
  "cleared",
]);

export type GoalPanelStatus = typeof GoalPanelStatus.Type;

export const goalPanelStatus = (goal: GoalState): GoalPanelStatus => {
  if (goal._tag !== "Bound" || goal.status === "active") {
    const tally = goalTally(goal);

    return tally.total > 0 && tally.met === tally.total ? "met" : "active";
  }

  return goal.status;
};

export const GoalThreadWork = Schema.Struct({
  spent: Spent,
  spentAtBinding: Spent,
  runningSince: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type GoalThreadWork = typeof GoalThreadWork.Type;

export const GoalPanel = Schema.Struct({
  goal: GoalState,
  tally: GoalTally,
  status: GoalPanelStatus,
  spentSinceBound: Spent,
  workedMillisSinceBound: NonNegativeInt,
  work: GoalThreadWork,
});

export type GoalPanel = typeof GoalPanel.Type;

const spentBetween = (before: Spent, after: Spent): Spent => ({
  tokens: Math.max(0, after.tokens - before.tokens),
  listMicros: Math.max(0, after.listMicros - before.listMicros),
  unpricedTokens: Math.max(0, after.unpricedTokens - before.unpricedTokens),
});

const countsWork = (goal: GoalState): boolean =>
  goal._tag === "Bound" && goal.status !== "cleared";

const panelOf = (
  goal: GoalState,
  rest: Pick<GoalPanel, "spentSinceBound" | "workedMillisSinceBound" | "work">
): GoalPanel => ({
  goal,
  tally: goalTally(goal),
  status: goalPanelStatus(goal),
  spentSinceBound: rest.spentSinceBound,
  workedMillisSinceBound: rest.workedMillisSinceBound,
  work: rest.work,
});

const withGoal = (panel: GoalPanel, goal: GoalState): GoalPanel =>
  panelOf(goal, panel);

const workedMillis = (
  goal: GoalState,
  runningSince: Option.Option<DateTime.Utc>,
  settledAt: DateTime.Utc
): number => {
  if (goal._tag !== "Bound" || Option.isNone(runningSince)) {
    return 0;
  }

  const from = DateTime.max(runningSince.value, goal.boundAt);

  return Math.max(
    0,
    DateTime.toEpochMillis(settledAt) - DateTime.toEpochMillis(from)
  );
};

const evolveGoal = Goal.definition.evolve;

const NO_WORK: GoalThreadWork = {
  spent: NOTHING_SPENT,
  spentAtBinding: NOTHING_SPENT,
  runningSince: Option.none(),
};

export class GoalPanelView extends Domain.View(
  "GoalPanelView",
  {
    from: [Goal, Thread],
    key: Goal,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: GoalPanel,
    initial: panelOf(
      { _tag: "Unbound" },
      {
        spentSinceBound: NOTHING_SPENT,
        workedMillisSinceBound: 0,
        work: NO_WORK,
      }
    ),
    keyOf: {
      RunStarted: ({ source }) => Goal.ref(source.id),
      RunSettled: ({ source }) => Goal.ref(source.id),
    },
    version: 1,
    evolve: {
      GoalBound: (panel, event, { envelope, source }) =>
        panelOf(
          evolveGoal.GoalBound(panel.goal, event, {
            ...envelope,
            id: source.id,
          }),
          {
            spentSinceBound: NOTHING_SPENT,
            workedMillisSinceBound: 0,
            work: { ...panel.work, spentAtBinding: panel.work.spent },
          }
        ),
      JudgeRunQueued: (panel, event, { envelope, source }) =>
        withGoal(
          panel,
          evolveGoal.JudgeRunQueued(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      VerdictRecorded: (panel, event, { envelope, source }) =>
        withGoal(
          panel,
          evolveGoal.VerdictRecorded(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      GoalPaused: (panel, event, { envelope, source }) =>
        withGoal(
          panel,
          evolveGoal.GoalPaused(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      GoalResumed: (panel, event, { envelope, source }) =>
        withGoal(
          panel,
          evolveGoal.GoalResumed(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      GoalCleared: (panel, event, { envelope, source }) =>
        withGoal(
          panel,
          evolveGoal.GoalCleared(panel.goal, event, {
            ...envelope,
            id: source.id,
          })
        ),
      RunStarted: (panel, event) => ({
        ...panel,
        work: { ...panel.work, runningSince: Option.some(event.at) },
      }),
      RunSettled: (panel, event) => {
        const counts = countsWork(panel.goal);
        const work: GoalThreadWork = {
          ...panel.work,
          spent: event.spentAfter,
          runningSince: Option.isSome(event.continuedBy)
            ? Option.some(event.at)
            : Option.none(),
        };

        return {
          ...panel,
          work,
          spentSinceBound: counts
            ? spentBetween(work.spentAtBinding, work.spent)
            : panel.spentSinceBound,
          workedMillisSinceBound: counts
            ? panel.workedMillisSinceBound +
              workedMillis(panel.goal, panel.work.runningSince, event.at)
            : panel.workedMillisSinceBound,
        };
      },
    },
  },
  {
    description:
      "A thread's goal panel: its objective, each criterion with its judge, state and latest verdict, the met and not met tally, its recent judge runs, whether the goal is active, paused, met or cleared, and what the thread spent and how long its runs worked since the goal was bound.",
  }
) {}

export const GoalPanelViewLive = GoalPanelView.toLayer(
  Effect.succeed(() => readBrainWide())
);
