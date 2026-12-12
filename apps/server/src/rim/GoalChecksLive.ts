import { Goal, QueueJudgeRun } from "@cairn/domain/aggregates/Goal";
import type { BoundGoal, CriterionRecord } from "@cairn/domain/aggregates/Goal";
import { JudgeRunId } from "@cairn/domain/Ids";
import type { CriterionId } from "@cairn/domain/Ids";
import type { CriterionSpec, Judge } from "@cairn/domain/Types";
import {
  GoalCheckRefused,
  GoalChecks,
  GoalsUnavailable,
} from "@cairn/harness/tools/GoalTools";
import type {
  CriterionCheck,
  GoalCheckRequest,
} from "@cairn/harness/tools/GoalTools";
import { DateTime, Duration, Effect, Layer, Option, Result } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const judgeRunIdOf = (taskId: number, index: number): JudgeRunId =>
  JudgeRunId.make(`judge.${String(taskId)}.${String(index)}`);

export const JUDGE_RUN_GRACE = Duration.minutes(2);

export const MODEL_JUDGE_RUN_LIMIT = Duration.minutes(5);

const runLimitOf = (judge: Judge): Duration.Duration =>
  judge._tag === "command"
    ? Duration.seconds(judge.timeoutSec)
    : MODEL_JUDGE_RUN_LIMIT;

export const isStillQueued = (
  goal: BoundGoal,
  criterion: CriterionSpec,
  now: DateTime.Utc
): boolean => {
  const expires = Duration.sum(runLimitOf(criterion.judge), JUDGE_RUN_GRACE);

  return goal.judgeRuns.some(
    (run) =>
      run.criterionId === criterion.id &&
      run.status === "queued" &&
      DateTime.isLessThan(now, DateTime.addDuration(run.queuedAt, expires))
  );
};

const inactiveRefusal = (status: "paused" | "cleared"): GoalCheckRefused =>
  new GoalCheckRefused({
    reason: status === "paused" ? "goal_paused" : "goal_cleared",
    unknown: [],
    known: [],
  });

export const inactiveGoalRefusal = (
  goal: BoundGoal
): Option.Option<GoalCheckRefused> =>
  goal.status === "active"
    ? Option.none()
    : Option.some(inactiveRefusal(goal.status));

export const selectedCriteria = (
  goal: BoundGoal,
  requested: ReadonlyArray<CriterionId>
): Result.Result<ReadonlyArray<CriterionRecord>, GoalCheckRefused> => {
  const known = goal.criteria.map((criterion) => criterion.spec.id);
  const unknown = requested.filter((id) => !known.includes(id));

  if (unknown.length > 0) {
    return Result.fail(
      new GoalCheckRefused({
        reason: "unknown_criteria",
        unknown: [...new Set(unknown)],
        known,
      })
    );
  }

  return Result.succeed(
    requested.length === 0
      ? goal.criteria
      : goal.criteria.filter((criterion) =>
          requested.includes(criterion.spec.id)
        )
  );
};

const unavailable = (cause: unknown) =>
  Effect.logWarning("a goal check could not be queued", cause).pipe(
    Effect.annotateLogs({ operation: "check" }),
    Effect.andThen(
      Effect.fail(new GoalsUnavailable({ operation: "check", cause }))
    )
  );

export const GoalChecksLive = Layer.effect(
  GoalChecks,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const queueOne = Effect.fn("GoalChecks.queueOne")(function* (
      request: GoalCheckRequest,
      goal: BoundGoal,
      criterion: CriterionRecord
    ) {
      const goals = yield* Goal;
      const { spec } = criterion;

      if (spec.judge._tag === "user") {
        return { criterion: spec, status: "user" } satisfies CriterionCheck;
      }

      if (spec.judge._tag === "command" && !request.commandsRun) {
        return {
          criterion: spec,
          status: "command_asks",
        } satisfies CriterionCheck;
      }

      if (isStillQueued(goal, spec, yield* DateTime.now)) {
        return {
          criterion: spec,
          status: "already_queued",
        } satisfies CriterionCheck;
      }

      yield* goals.send(
        new QueueJudgeRun({
          threadId: request.threadId,
          judgeRunId: judgeRunIdOf(
            request.taskId,
            goal.criteria.findIndex((found) => found.spec.id === spec.id)
          ),
          criterionId: spec.id,
        })
      );

      return { criterion: spec, status: "queued" } satisfies CriterionCheck;
    });

    const checkGoal = (request: GoalCheckRequest) =>
      access.run(
        Effect.gen(function* () {
          const goals = yield* Goal;
          const goal = yield* goals.get(request.threadId);

          if (goal._tag !== "Bound") {
            return yield* new GoalCheckRefused({
              reason: "no_goal",
              unknown: [],
              known: [],
            });
          }

          const inactive = inactiveGoalRefusal(goal);

          if (Option.isSome(inactive)) {
            return yield* inactive.value;
          }

          const selected = selectedCriteria(goal, request.criteria);

          if (Result.isFailure(selected)) {
            return yield* selected.failure;
          }

          return yield* Effect.forEach(selected.success, (criterion) =>
            queueOne(request, goal, criterion)
          );
        })
      );

    const check = (request: GoalCheckRequest) =>
      checkGoal(request).pipe(
        Effect.tap((checks) =>
          Effect.logInfo("goal.checked").pipe(
            Effect.annotateLogs({
              event: "goal.checked",
              threadId: request.threadId,
              queued: checks.filter((found) => found.status === "queued")
                .length,
            })
          )
        ),
        Effect.catchTags({
          GoalNotBound: () =>
            Effect.fail(
              new GoalCheckRefused({
                reason: "no_goal",
                unknown: [],
                known: [],
              })
            ),
          GoalInactive: (error) => Effect.fail(inactiveRefusal(error.status)),
          UnknownCriterion: (error) =>
            Effect.fail(
              new GoalCheckRefused({
                reason: "unknown_criteria",
                unknown: [error.criterionId],
                known: [],
              })
            ),
        }),
        Effect.catchDefect(unavailable)
      );

    return GoalChecks.of({ check });
  })
);
