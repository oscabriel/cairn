import type { BoundGoal } from "@cairn/domain/aggregates/Goal";
import { CriterionId, JudgeRunId } from "@cairn/domain/Ids";
import type { CriterionSpec } from "@cairn/domain/Types";
import { DisplayText } from "@cairn/domain/Types";
import {
  GOAL_CHECK_CLEARED_TEXT,
  GOAL_CHECK_PAUSED_TEXT,
  goalCheckRefusalText,
} from "@cairn/harness/tools/GoalTools";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Duration, Option } from "effect";

import {
  inactiveGoalRefusal,
  isStillQueued,
  JUDGE_RUN_GRACE,
  MODEL_JUDGE_RUN_LIMIT,
} from "../src/rim/GoalChecksLive.ts";

const QUEUED_AT = DateTime.makeUnsafe(0);

const build: CriterionSpec = {
  id: CriterionId.make("build"),
  text: "The build passes.",
  judge: {
    _tag: "command",
    argv: ["pnpm", "build"],
    expectExit: 0,
    timeoutSec: 60,
  },
};

const notes: CriterionSpec = {
  id: CriterionId.make("notes"),
  text: "The notes list every change.",
  judge: {
    _tag: "model",
    spec: Option.none(),
    rubric: DisplayText.make("Each change is named."),
  },
};

const goalWith = (criterion: CriterionSpec): BoundGoal => ({
  _tag: "Bound",
  origin: Option.none(),
  objective: DisplayText.make("Ship the release"),
  criteria: [
    {
      spec: criterion,
      state: "pending",
      verdict: Option.none(),
      changedAt: QUEUED_AT,
    },
  ],
  judgeRuns: [
    {
      judgeRunId: JudgeRunId.make("judge.1.0"),
      criterionId: criterion.id,
      status: "queued",
      queuedAt: QUEUED_AT,
    },
  ],
  boundAt: QUEUED_AT,
  status: "active",
});

const after = (duration: Duration.Duration) =>
  DateTime.addDuration(QUEUED_AT, duration);

describe("a judge run that never ended", () => {
  it("holds a criterion's next check back only until its time limit and a grace have passed", () => {
    const commandLimit = Duration.sum(Duration.seconds(60), JUDGE_RUN_GRACE);
    const modelLimit = Duration.sum(MODEL_JUDGE_RUN_LIMIT, JUDGE_RUN_GRACE);

    expect([
      isStillQueued(goalWith(build), build, after(Duration.seconds(30))),
      isStillQueued(
        goalWith(build),
        build,
        after(Duration.sum(commandLimit, Duration.seconds(1)))
      ),
      isStillQueued(goalWith(notes), notes, after(Duration.minutes(3))),
      isStillQueued(
        goalWith(notes),
        notes,
        after(Duration.sum(modelLimit, Duration.seconds(1)))
      ),
    ]).toStrictEqual([true, false, true, false]);
  });
});

const refusalOf = (status: BoundGoal["status"]) =>
  Option.map(
    inactiveGoalRefusal({ ...goalWith(build), status }),
    goalCheckRefusalText
  );

describe("goal_check on a goal the user paused or cleared", () => {
  it("refuses and says why, and checks an active goal", () => {
    expect([
      refusalOf("active"),
      refusalOf("paused"),
      refusalOf("cleared"),
    ]).toStrictEqual([
      Option.none(),
      Option.some(GOAL_CHECK_PAUSED_TEXT),
      Option.some(GOAL_CHECK_CLEARED_TEXT),
    ]);
  });
});
