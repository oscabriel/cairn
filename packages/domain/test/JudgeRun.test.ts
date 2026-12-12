import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  Goal,
  GoalBound,
  JudgeRunQueued,
  QueueJudgeRun,
  VerdictRecorded,
} from "../src/aggregates/Goal.ts";
import type { GoalState } from "../src/aggregates/Goal.ts";
import {
  judgeRunStandingOf,
  verdictRequestIdOf,
} from "../src/sagas/JudgeRun.ts";
import type { Verdict } from "../src/Types.ts";
import {
  C1,
  C2,
  C3,
  CLOCK_START,
  commandJudge,
  criterion,
  J1,
  J2,
  modelJudge,
  SONNET,
  STORY_START,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const goal = Goal.ref(T1);

const criteria = [
  criterion(C1),
  criterion(C2, modelJudge),
  criterion(C3, commandJudge),
];

const bound = new GoalBound({
  origin: Option.none(),
  objective: "Ship it",
  criteria,
});

const queue = (judgeRunId = J1, criterionId = C3) =>
  new QueueJudgeRun({ threadId: T1, judgeRunId, criterionId });

const commandVerdict = (ok: boolean, judgeRunId = J1): Verdict => ({
  ok,
  judge: "command",
  judgeRunId: Option.some(judgeRunId),
  evidence: {
    exitCode: Option.some(ok ? 0 : 1),
    outputTail: Option.none(),
    commit: Option.none(),
    model: Option.none(),
    note: Option.none(),
  },
  at: CLOCK_START,
});

describe("a judge run", () => {
  it.effect(
    "runs the criterion's judge once, records its verdict and leaves one note that does not wake the thread",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({ verdicts: [[C3, true]] });

        yield* story(
          Story.given(goal, bound),
          Story.when(queue()),
          committed(
            goal,
            new JudgeRunQueued({ judgeRunId: J1, criterionId: C3 }),
            new VerdictRecorded({
              criterionId: C3,
              state: "met",
              verdict: commandVerdict(true),
            })
          ),
          Story.state(goal, (state) => {
            expect(
              state._tag === "Bound" &&
                state.criteria.map((found) => [found.spec.id, found.state])
            ).toStrictEqual([
              [C1, "pending"],
              [C2, "pending"],
              [C3, "met"],
            ]);
          })
        ).pipe(withFrozenClock);

        expect({
          judged: ports.callsOf("Judge").map(({ request }) => request),
          notes: ports.callsOf("Note").map(({ delivery }) => delivery),
        }).toStrictEqual({
          judged: [
            {
              threadId: T1,
              judgeRunId: J1,
              objective: "Ship it",
              criterion: criterion(C3, commandJudge),
            },
          ],
          notes: [
            {
              threadId: T1,
              requestId: verdictRequestIdOf(J1),
              note: {
                _tag: "Verdict",
                judgeRunId: J1,
                criterionId: C3,
                criterion: `criterion ${C3}`,
                verdict: commandVerdict(true),
                recorded: true,
              },
              wake: false,
            },
          ],
        });
      })
  );

  it.effect(
    "records a failing model verdict as not met with the judge's model",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(goal, bound),
          Story.when(queue(J2, C2)),
          committed(
            goal,
            new JudgeRunQueued({ judgeRunId: J2, criterionId: C2 }),
            new VerdictRecorded({
              criterionId: C2,
              state: "not_met",
              verdict: {
                ok: false,
                judge: "model",
                judgeRunId: Option.some(J2),
                evidence: {
                  exitCode: Option.none(),
                  outputTail: Option.none(),
                  commit: Option.none(),
                  model: Option.some(SONNET),
                  note: Option.none(),
                },
                at: CLOCK_START,
              },
            })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Note").map(({ delivery }) => delivery.wake)
        ).toStrictEqual([false]);
      })
  );

  it.effect("judges and records a replayed queue of the same run once", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({ verdicts: [[C3, true]] });

      yield* story(
        Story.given(goal, bound),
        Story.when(queue()),
        committed(
          goal,
          new JudgeRunQueued({ judgeRunId: J1, criterionId: C3 }),
          new VerdictRecorded({
            criterionId: C3,
            state: "met",
            verdict: commandVerdict(true),
          })
        ),
        Story.when(queue()),
        committed(goal)
      ).pipe(withFrozenClock);

      expect([
        ports.callsOf("Judge").length,
        ports.callsOf("Note").length,
      ]).toStrictEqual([1, 1]);
    })
  );

  it.effect(
    "never runs a judge for a criterion the user judges, which only the user marks",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({ verdicts: [[C1, true]] });

        yield* story(
          Story.given(goal, bound),
          Story.when(queue(J1, C1)),
          committed(
            goal,
            new JudgeRunQueued({ judgeRunId: J1, criterionId: C1 })
          ),
          Story.state(goal, (state) => {
            expect(
              state._tag === "Bound" &&
                state.criteria.map((found) => found.state)
            ).toStrictEqual(["pending", "pending", "pending"]);
          })
        ).pipe(withFrozenClock);

        expect(ports.callsOf("Judge")).toStrictEqual([]);
      })
  );
});

const withRuns = (
  runs: ReadonlyArray<
    readonly [typeof J1, "queued" | "recorded" | "superseded"]
  >
): GoalState => ({
  _tag: "Bound",
  origin: Option.none(),
  objective: "Ship it",
  criteria: [],
  judgeRuns: runs.map(([judgeRunId, status]) => ({
    judgeRunId,
    criterionId: C3,
    status,
    queuedAt: STORY_START,
  })),
  boundAt: STORY_START,
  status: "active",
});

describe("a judge run's standing", () => {
  it("records only a run still queued, and counts a run already recorded as done", () => {
    expect([
      judgeRunStandingOf({ _tag: "Unbound" }, J1),
      judgeRunStandingOf(withRuns([]), J1),
      judgeRunStandingOf(
        withRuns([
          [J1, "superseded"],
          [J2, "queued"],
        ]),
        J1
      ),
      judgeRunStandingOf(withRuns([[J1, "queued"]]), J1),
      judgeRunStandingOf(withRuns([[J1, "recorded"]]), J1),
    ]).toStrictEqual(["gone", "gone", "gone", "queued", "recorded"]);
  });
});
