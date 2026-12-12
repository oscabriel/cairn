import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandThreadFrom } from "../CommandAccess.ts";
import { CriterionId, JudgeRunId, ThreadId } from "../Ids.ts";
import {
  CriterionSpec,
  CriterionState,
  DisplayText,
  hasUniqueCriteria,
  JudgeKind,
  Note,
  PeerOrigin,
  Verdict,
} from "../Types.ts";

export const RECENT_JUDGE_RUNS = 32;

export const CriterionRecord = Schema.Struct({
  spec: CriterionSpec,
  state: CriterionState,
  verdict: Schema.OptionFromNullOr(Verdict),
  changedAt: Schema.DateTimeUtc,
});

export type CriterionRecord = typeof CriterionRecord.Type;

export const JudgeRunStatus = Schema.Literals([
  "queued",
  "recorded",
  "superseded",
]);

export const JudgeRunRecord = Schema.Struct({
  judgeRunId: JudgeRunId,
  criterionId: CriterionId,
  status: JudgeRunStatus,
  queuedAt: Schema.DateTimeUtc,
});

export type JudgeRunRecord = typeof JudgeRunRecord.Type;

export const GoalStatus = Schema.Literals(["active", "paused", "cleared"]);

export type GoalStatus = typeof GoalStatus.Type;

export const BoundGoal = Schema.TaggedStruct("Bound", {
  origin: PeerOrigin,
  objective: DisplayText,
  criteria: Schema.Array(CriterionRecord),
  judgeRuns: Schema.Array(JudgeRunRecord),
  boundAt: Schema.DateTimeUtc,
  status: GoalStatus.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("active" as const))
  ),
});

export type BoundGoal = typeof BoundGoal.Type;

export const GoalState = Schema.Union([
  Schema.TaggedStruct("Unbound", {}),
  BoundGoal,
]);

export type GoalState = typeof GoalState.Type;

export class GoalBound extends Domain.Event("GoalBound", {
  origin: PeerOrigin,
  objective: DisplayText,
  criteria: Schema.Array(CriterionSpec),
}) {}

export class JudgeRunQueued extends Domain.Event("JudgeRunQueued", {
  judgeRunId: JudgeRunId,
  criterionId: CriterionId,
}) {}

export class VerdictRecorded extends Domain.Event("VerdictRecorded", {
  criterionId: CriterionId,
  state: CriterionState,
  verdict: Verdict,
}) {}

export class GoalPaused extends Domain.Event("GoalPaused", {}) {}

export class GoalResumed extends Domain.Event("GoalResumed", {}) {}

export class GoalCleared extends Domain.Event("GoalCleared", {}) {}

export class GoalNotBound extends Domain.Rejection(
  "GoalNotBound",
  { threadId: ThreadId },
  { httpApiStatus: 404 }
) {}

export class GoalInactive extends Domain.Rejection(
  "GoalInactive",
  { threadId: ThreadId, status: Schema.Literals(["paused", "cleared"]) },
  { httpApiStatus: 409 }
) {}

export class NotUserJudged extends Domain.Rejection(
  "NotUserJudged",
  { criterionId: CriterionId },
  { httpApiStatus: 409 }
) {}

export class UnknownCriterion extends Domain.Rejection(
  "UnknownCriterion",
  { criterionId: CriterionId },
  { httpApiStatus: 404 }
) {}

export class InvalidVerdict extends Domain.Rejection(
  "InvalidVerdict",
  { criterionId: CriterionId, expected: JudgeKind, judge: JudgeKind },
  { httpApiStatus: 409 }
) {}

export class InvalidCriteria extends Domain.Rejection(
  "InvalidCriteria",
  { reason: Schema.Literals(["empty", "duplicate_id"]) },
  { httpApiStatus: 400 }
) {}

export class BindGoal extends Domain.Command("BindGoal", {
  input: {
    threadId: ThreadId,
    origin: PeerOrigin,
    objective: DisplayText,
    criteria: Schema.Array(CriterionSpec).check(Schema.isMaxLength(32)),
  },
  events: [GoalBound],
  rejects: [InvalidCriteria],
}) {}

export class QueueJudgeRun extends Domain.Command("QueueJudgeRun", {
  input: {
    threadId: ThreadId,
    judgeRunId: JudgeRunId,
    criterionId: CriterionId,
  },
  events: [JudgeRunQueued],
  rejects: [GoalNotBound, GoalInactive, UnknownCriterion],
}) {}

export class RecordVerdict extends Domain.Command("RecordVerdict", {
  input: { threadId: ThreadId, criterionId: CriterionId, verdict: Verdict },
  events: [VerdictRecorded],
  rejects: [GoalNotBound, UnknownCriterion, InvalidVerdict],
}) {}

export class MarkUserCriterion extends Domain.Command("MarkUserCriterion", {
  middleware: [AuthMiddleware],
  input: {
    threadId: ThreadId,
    criterionId: CriterionId,
    ok: Schema.Boolean,
    note: Note,
  },
  events: [VerdictRecorded],
  rejects: [
    GoalNotBound,
    GoalInactive,
    UnknownCriterion,
    NotUserJudged,
    Forbidden,
  ],
}) {}

export class PauseGoal extends Domain.Command("PauseGoal", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [GoalPaused],
  rejects: [GoalNotBound, GoalInactive, Forbidden],
}) {}

export class ResumeGoal extends Domain.Command("ResumeGoal", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [GoalResumed],
  rejects: [GoalNotBound, GoalInactive, Forbidden],
}) {}

export class ClearGoal extends Domain.Command("ClearGoal", {
  middleware: [AuthMiddleware],
  input: { threadId: ThreadId },
  events: [GoalCleared],
  rejects: [GoalNotBound, Forbidden],
}) {}

export const criteriaProblem = (
  criteria: ReadonlyArray<CriterionSpec>
): Option.Option<InvalidCriteria> => {
  if (criteria.length === 0) {
    return Option.some(new InvalidCriteria({ reason: "empty" }));
  }

  return hasUniqueCriteria(criteria)
    ? Option.none()
    : Option.some(new InvalidCriteria({ reason: "duplicate_id" }));
};

export const goalBound = (
  origin: PeerOrigin,
  objective: DisplayText,
  criteria: ReadonlyArray<CriterionSpec>
): GoalBound | InvalidCriteria => {
  const problem = criteriaProblem(criteria);

  return Option.isSome(problem)
    ? problem.value
    : new GoalBound({ origin, objective, criteria });
};

const boundGoal = (
  state: GoalState,
  threadId: ThreadId
): BoundGoal | GoalNotBound =>
  state._tag === "Bound" ? state : new GoalNotBound({ threadId });

const activeGoal = (
  state: GoalState,
  threadId: ThreadId
): BoundGoal | GoalNotBound | GoalInactive => {
  const bound = boundGoal(state, threadId);

  return bound._tag === "Bound" && bound.status !== "active"
    ? new GoalInactive({ threadId, status: bound.status })
    : bound;
};

const lifecycleGoal = Effect.fn("Goal.lifecycleGoal")(function* (
  state: GoalState,
  threadId: ThreadId
) {
  const bound = boundGoal(state, threadId);

  if (bound._tag !== "Bound") {
    return yield* bound;
  }

  yield* commandThreadFrom(bound.origin);

  return bound;
});

const supersedeQueued = (
  runs: ReadonlyArray<JudgeRunRecord>
): ReadonlyArray<JudgeRunRecord> =>
  runs.map((run) =>
    run.status === "queued" ? { ...run, status: "superseded" as const } : run
  );

const withStatus = (state: GoalState, status: GoalStatus): GoalState =>
  state._tag === "Bound" ? { ...state, status } : state;

const criterionOf = (
  goal: BoundGoal,
  criterionId: CriterionId
): Option.Option<CriterionRecord> =>
  Option.fromUndefinedOr(
    goal.criteria.find((criterion) => criterion.spec.id === criterionId)
  );

const isSupersededRun = (
  goal: BoundGoal,
  judgeRunId: Option.Option<JudgeRunId>
): boolean =>
  Option.isSome(judgeRunId) &&
  goal.judgeRuns.some(
    (run) => run.judgeRunId === judgeRunId.value && run.status === "superseded"
  );

const trimRecordedRuns = (
  runs: ReadonlyArray<JudgeRunRecord>
): ReadonlyArray<JudgeRunRecord> => {
  const recorded = runs
    .filter((run) => run.status !== "queued")
    .map((run) => run.judgeRunId);
  const dropped = new Set(
    recorded.slice(0, Math.max(0, recorded.length - RECENT_JUDGE_RUNS))
  );

  return runs.filter((run) => !dropped.has(run.judgeRunId));
};

const verdictRecorded = (criterionId: CriterionId, verdict: Verdict) =>
  new VerdictRecorded({
    criterionId,
    state: verdict.ok ? "met" : "not_met",
    verdict,
  });

export class Goal extends Domain.Aggregate(
  "Goal",
  {
    id: ThreadId,
    state: GoalState,
    initial: { _tag: "Unbound" },
    invariants: {
      CriteriaAreUniqueAndPresent: (goal) =>
        goal._tag === "Unbound" ||
        hasUniqueCriteria(goal.criteria.map((criterion) => criterion.spec)),
    },
    commands: [
      BindGoal,
      QueueJudgeRun,
      RecordVerdict,
      MarkUserCriterion,
      PauseGoal,
      ResumeGoal,
      ClearGoal,
    ],
    keyOf: (command) => command.threadId,
    decide: {
      BindGoal: (_, command) => {
        const bound = goalBound(
          command.origin,
          command.objective,
          command.criteria
        );

        return bound._tag === "GoalBound" ? [bound] : bound;
      },
      QueueJudgeRun: (goal, command) => {
        const bound = activeGoal(goal, command.threadId);

        if (bound._tag !== "Bound") {
          return bound;
        }

        if (Option.isNone(criterionOf(bound, command.criterionId))) {
          return new UnknownCriterion({ criterionId: command.criterionId });
        }

        return bound.judgeRuns.some(
          (run) => run.judgeRunId === command.judgeRunId
        )
          ? []
          : [
              new JudgeRunQueued({
                judgeRunId: command.judgeRunId,
                criterionId: command.criterionId,
              }),
            ];
      },
      RecordVerdict: (goal, command) => {
        const bound = boundGoal(goal, command.threadId);

        if (bound._tag !== "Bound") {
          return bound;
        }

        const criterion = criterionOf(bound, command.criterionId);

        if (Option.isNone(criterion)) {
          return new UnknownCriterion({ criterionId: command.criterionId });
        }

        const expected = criterion.value.spec.judge._tag;

        if (expected !== command.verdict.judge) {
          return new InvalidVerdict({
            criterionId: command.criterionId,
            expected,
            judge: command.verdict.judge,
          });
        }

        return bound.status === "cleared" ||
          isSupersededRun(bound, command.verdict.judgeRunId)
          ? []
          : [verdictRecorded(command.criterionId, command.verdict)];
      },
      MarkUserCriterion: Effect.fn("Goal.MarkUserCriterion")(
        function* (goal, command, context) {
          const bound = boundGoal(goal, command.threadId);

          if (bound._tag !== "Bound") {
            return yield* bound;
          }

          yield* commandThreadFrom(bound.origin);

          if (bound.status === "cleared") {
            return yield* new GoalInactive({
              threadId: command.threadId,
              status: "cleared",
            });
          }

          const criterion = criterionOf(bound, command.criterionId);

          if (Option.isNone(criterion)) {
            return yield* new UnknownCriterion({
              criterionId: command.criterionId,
            });
          }

          return criterion.value.spec.judge._tag === "user"
            ? [
                verdictRecorded(command.criterionId, {
                  ok: command.ok,
                  judge: "user",
                  judgeRunId: Option.none(),
                  evidence: {
                    exitCode: Option.none(),
                    outputTail: Option.none(),
                    commit: Option.none(),
                    model: Option.none(),
                    note: command.note,
                  },
                  at: context.now,
                }),
              ]
            : yield* new NotUserJudged({ criterionId: command.criterionId });
        }
      ),
      PauseGoal: Effect.fn("Goal.PauseGoal")(function* (goal, command) {
        const bound = yield* lifecycleGoal(goal, command.threadId);

        if (bound.status === "cleared") {
          return yield* new GoalInactive({
            threadId: command.threadId,
            status: "cleared",
          });
        }

        return bound.status === "paused" ? [] : [new GoalPaused()];
      }),
      ResumeGoal: Effect.fn("Goal.ResumeGoal")(function* (goal, command) {
        const bound = yield* lifecycleGoal(goal, command.threadId);

        if (bound.status === "cleared") {
          return yield* new GoalInactive({
            threadId: command.threadId,
            status: "cleared",
          });
        }

        return bound.status === "active" ? [] : [new GoalResumed()];
      }),
      ClearGoal: Effect.fn("Goal.ClearGoal")(function* (goal, command) {
        const bound = yield* lifecycleGoal(goal, command.threadId);

        return bound.status === "cleared" ? [] : [new GoalCleared()];
      }),
    },
    evolve: {
      GoalBound: (_, event, envelope) => ({
        _tag: "Bound" as const,
        origin: event.origin,
        objective: event.objective,
        criteria: event.criteria.map((spec) => ({
          spec,
          state: "pending" as const,
          verdict: Option.none(),
          changedAt: envelope.at,
        })),
        judgeRuns: [],
        boundAt: envelope.at,
        status: "active" as const,
      }),
      JudgeRunQueued: (goal, event, envelope) =>
        goal._tag === "Bound"
          ? {
              ...goal,
              judgeRuns: [
                ...goal.judgeRuns.map((run) =>
                  run.criterionId === event.criterionId &&
                  run.status === "queued"
                    ? { ...run, status: "superseded" as const }
                    : run
                ),
                {
                  judgeRunId: event.judgeRunId,
                  criterionId: event.criterionId,
                  status: "queued" as const,
                  queuedAt: envelope.at,
                },
              ],
            }
          : goal,
      VerdictRecorded: (goal, event, envelope) => {
        if (goal._tag !== "Bound") {
          return goal;
        }

        const { judgeRunId } = event.verdict;

        return {
          ...goal,
          criteria: goal.criteria.map((criterion) =>
            criterion.spec.id === event.criterionId
              ? {
                  ...criterion,
                  state: event.state,
                  verdict: Option.some(event.verdict),
                  changedAt: envelope.at,
                }
              : criterion
          ),
          judgeRuns: trimRecordedRuns(
            goal.judgeRuns.map((run) =>
              Option.isSome(judgeRunId) && run.judgeRunId === judgeRunId.value
                ? { ...run, status: "recorded" as const }
                : run
            )
          ),
        };
      },
      GoalPaused: (goal) => withStatus(goal, "paused"),
      GoalResumed: (goal) => withStatus(goal, "active"),
      GoalCleared: (goal) =>
        goal._tag === "Bound"
          ? {
              ...goal,
              status: "cleared" as const,
              judgeRuns: supersedeQueued(goal.judgeRuns),
            }
          : goal,
    },
  },
  {
    description:
      "A goal thread's objective and criteria, each with the judge that decides it, its latest verdict and its judge runs, and whether the goal is active, paused or cleared. A paused or cleared goal queues no judge run; clearing keeps the record, drops the runs still queued and lets a new goal be bound.",
  }
) {}
