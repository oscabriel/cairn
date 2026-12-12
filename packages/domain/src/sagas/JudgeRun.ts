import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import { Goal, JudgeRunQueued, RecordVerdict } from "../aggregates/Goal.ts";
import type { BoundGoal, GoalState } from "../aggregates/Goal.ts";
import type { CriterionId } from "../Ids.ts";
import { JudgeRunId, ThreadId } from "../Ids.ts";
import {
  HarnessFailed,
  JudgePort,
  PiHarnessPort,
  RequestId,
} from "../Ports.ts";
import { CriterionSpec, DisplayText, Verdict } from "../Types.ts";

export const VERDICT_NOTE_ATTEMPTS = 5;

export const JudgeRunInput = {
  threadId: ThreadId,
  objective: DisplayText,
  criterion: CriterionSpec,
};

export type JudgeRunPayload = Schema.Struct.Type<typeof JudgeRunInput> & {
  readonly key: JudgeRunId;
};

export const verdictRequestIdOf = (judgeRunId: JudgeRunId): RequestId =>
  RequestId.make(`verdict:${judgeRunId}`);

export const JudgeRunStanding = Schema.Literals(["queued", "recorded", "gone"]);

export type JudgeRunStanding = typeof JudgeRunStanding.Type;

export const judgeRunStandingOf = (
  goal: GoalState,
  judgeRunId: JudgeRunId
): JudgeRunStanding => {
  if (goal._tag !== "Bound") {
    return "gone";
  }

  const run = goal.judgeRuns.find((found) => found.judgeRunId === judgeRunId);

  if (run === undefined || run.status === "superseded") {
    return "gone";
  }

  return run.status;
};

export const goalCriterionOf = (
  goal: GoalState,
  criterionId: CriterionId
): Option.Option<{
  readonly goal: BoundGoal;
  readonly criterion: CriterionSpec;
}> =>
  goal._tag === "Bound"
    ? Option.map(
        Option.fromUndefinedOr(
          goal.criteria.find((found) => found.spec.id === criterionId)
        ),
        (found) => ({ goal, criterion: found.spec })
      )
    : Option.none();

export class JudgeRun extends Domain.Saga(
  "JudgeRun",
  { key: JudgeRunId, input: JudgeRunInput },
  {
    description:
      "Run one criterion's outside judge for a judge run goal_check queued: a command judge's argv in the thread's folder or a model judge on its model, record the verdict unless the run was replaced or the goal changed since it was queued, then leave the thread a verdict note that does not wake it. A judge that cannot run records a not met verdict saying why, so a criterion is never left waiting on a run that ended.",
  }
) {}

export const JudgeRunLive = JudgeRun.toLayer(
  Effect.gen(function* () {
    const judges = yield* JudgePort;
    const harness = yield* PiHarnessPort;
    const goals = yield* Goal;

    const judge = (payload: JudgeRunPayload) =>
      Activity.make({
        name: "judge",
        success: Verdict,
        execute: judges.run({
          threadId: payload.threadId,
          judgeRunId: payload.key,
          objective: payload.objective,
          criterion: payload.criterion,
        }),
      });

    const record = (payload: JudgeRunPayload, verdict: Verdict) =>
      Activity.make({
        name: "record-verdict",
        success: Schema.Boolean,
        execute: Effect.gen(function* () {
          const goal = yield* goals.get(payload.threadId).pipe(Effect.orDie);
          const standing = judgeRunStandingOf(goal, payload.key);

          if (standing !== "queued") {
            return standing === "recorded";
          }

          return yield* goals
            .send(
              new RecordVerdict({
                threadId: payload.threadId,
                criterionId: payload.criterion.id,
                verdict,
              })
            )
            .pipe(
              Effect.as(true),
              Effect.catchTags({
                GoalNotBound: () => Effect.succeed(false),
                UnknownCriterion: () => Effect.succeed(false),
                InvalidVerdict: () => Effect.succeed(false),
              })
            );
        }),
      });

    const leaveNote = (
      payload: JudgeRunPayload,
      verdict: Verdict,
      recorded: boolean
    ) =>
      Activity.make({
        name: "deliver-verdict-note",
        error: HarnessFailed,
        execute: harness.deliverNote({
          threadId: payload.threadId,
          requestId: verdictRequestIdOf(payload.key),
          note: {
            _tag: "Verdict",
            judgeRunId: payload.key,
            criterionId: payload.criterion.id,
            criterion: payload.criterion.text,
            verdict,
            recorded,
          },
          wake: false,
        }),
      });

    return Effect.fn("JudgeRun.run")(function* (payload: JudgeRunPayload) {
      const verdict = yield* judge(payload);
      const recorded = yield* record(payload, verdict);

      yield* Effect.logInfo("goal.judged").pipe(
        Effect.annotateLogs({
          event: "goal.judged",
          threadId: payload.threadId,
          judgeRunId: payload.key,
          criterionId: payload.criterion.id,
          ok: verdict.ok,
          recorded,
        })
      );

      yield* leaveNote(payload, verdict, recorded).pipe(
        Activity.retry({ times: VERDICT_NOTE_ATTEMPTS }),
        Effect.catchTag("HarnessFailed", (error) =>
          Effect.logWarning("the verdict note could not be left", error).pipe(
            Effect.annotateLogs({
              event: "goal.verdict_note_failed",
              threadId: payload.threadId,
              judgeRunId: payload.key,
            })
          )
        )
      );
    });
  })
);

export class JudgeRunOnQueued extends Domain.Policy(
  "JudgeRunOnQueued",
  { from: Goal, on: [JudgeRunQueued] },
  {
    description:
      "Start the JudgeRun saga for each judge run goal_check queues, keyed by the run, with the goal's objective and the criterion as the goal holds them; a run whose criterion is no longer in the goal, or is one the user judges, starts nothing.",
  }
) {}

export const JudgeRunOnQueuedLive = JudgeRunOnQueued.toLayer(
  Effect.gen(function* () {
    const runs = yield* JudgeRun;
    const goals = yield* Goal;

    return Effect.fn("JudgeRunOnQueued.handle")(function* ({ source, event }) {
      const goal = yield* goals.get(source).pipe(Effect.orDie);
      const found = Option.filter(
        goalCriterionOf(goal, event.criterionId),
        ({ criterion }) => criterion.judge._tag !== "user"
      );

      if (Option.isNone(found)) {
        yield* Effect.logInfo("judge run not started").pipe(
          Effect.annotateLogs({
            event: "goal.judge_skipped",
            threadId: source.id,
            judgeRunId: event.judgeRunId,
          })
        );
        return;
      }

      yield* runs.start(event.judgeRunId, {
        threadId: source.id,
        objective: found.value.goal.objective,
        criterion: found.value.criterion,
      });
    });
  })
);
