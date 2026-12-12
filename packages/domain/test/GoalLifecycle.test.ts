import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";

import {
  ClearGoal,
  Goal,
  GoalBound,
  GoalCleared,
  GoalInactive,
  GoalNotBound,
  GoalPaused,
  GoalResumed,
  GoalState,
  JudgeRunQueued,
  MarkUserCriterion,
  PauseGoal,
  QueueJudgeRun,
  RecordVerdict,
  ResumeGoal,
  VerdictRecorded,
} from "../src/aggregates/Goal.ts";
import { Project, ProjectAdded } from "../src/aggregates/Project.ts";
import { RunSettled, RunStarted, Thread } from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { RunId } from "../src/Ids.ts";
import type { Spent, Verdict } from "../src/Types.ts";
import { GoalPanelView } from "../src/views/GoalPanelView.ts";
import { ShellSidebarView } from "../src/views/ShellSidebarView.ts";
import {
  C1,
  C2,
  C3,
  CLOCK_START,
  commandJudge,
  criterion,
  deviceActor,
  J1,
  J2,
  launchedHistory,
  modelJudge,
  NO_SPEND,
  P1,
  PEER,
  peerActor,
  R1,
  R2,
  requestLaunch,
  T1,
  STORY_START,
  T2,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const goal = Goal.ref(T1);

const bound = new GoalBound({
  origin: Option.none(),
  objective: "Ship it",
  criteria: [
    criterion(C1),
    criterion(C2, modelJudge),
    criterion(C3, commandJudge),
  ],
});

const minutesIn = (minutes: number) => DateTime.add(STORY_START, { minutes });

const spentOf = (tokens: number, listMicros: number): Spent => ({
  tokens,
  listMicros,
  unpricedTokens: 0,
});

const startedAt = (runId: RunId, minutes: number) =>
  new RunStarted({ runId, at: minutesIn(minutes) });

const settledAt = (runId: RunId, minutes: number, spentAfter: Spent) =>
  new RunSettled({
    runId,
    at: minutesIn(minutes),
    outcome: "completed",
    errorClass: Option.none(),
    receipt: NO_SPEND,
    spentAfter,
    continuedBy: Option.none(),
  });

const commandVerdict = (judgeRunId: typeof J1): Verdict => ({
  ok: true,
  judge: "command",
  judgeRunId: Option.some(judgeRunId),
  evidence: {
    exitCode: Option.some(0),
    outputTail: Option.none(),
    commit: Option.none(),
    model: Option.none(),
    note: Option.none(),
  },
  at: CLOCK_START,
});

const queue = (judgeRunId: typeof J1) =>
  new QueueJudgeRun({ threadId: T1, judgeRunId, criterionId: C3 });

describe("a goal's lifecycle", () => {
  it.effect(
    "pauses, resumes and clears a goal, and does nothing when it is already there",
    () =>
      story(
        asDevice,
        Story.given(goal, bound),
        Story.state(goal, { status: "active" }),
        Story.when(new PauseGoal({ threadId: T1 })),
        committed(goal, new GoalPaused()),
        Story.state(goal, { status: "paused" }),
        Story.when(new PauseGoal({ threadId: T1 })),
        committed(goal),
        Story.when(new ResumeGoal({ threadId: T1 })),
        committed(goal, new GoalResumed()),
        Story.state(goal, { status: "active" }),
        Story.when(new ResumeGoal({ threadId: T1 })),
        committed(goal),
        Story.when(new ClearGoal({ threadId: T1 })),
        committed(goal, new GoalCleared()),
        Story.state(goal, { status: "cleared", objective: "Ship it" }),
        Story.when(new ClearGoal({ threadId: T1 })),
        committed(goal)
      ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses to pause or resume a cleared goal, and binds a new goal over it as active",
    () =>
      story(
        asDevice,
        Story.given(goal, bound, new GoalCleared()),
        Story.when(new PauseGoal({ threadId: T1 })),
        Story.rejected(new GoalInactive({ threadId: T1, status: "cleared" })),
        Story.when(new ResumeGoal({ threadId: T1 })),
        Story.rejected(new GoalInactive({ threadId: T1, status: "cleared" })),
        Story.when(
          new MarkUserCriterion({
            threadId: T1,
            criterionId: C1,
            ok: true,
            note: Option.none(),
          })
        ),
        Story.rejected(new GoalInactive({ threadId: T1, status: "cleared" })),
        committed(goal),
        Story.given(
          goal,
          new GoalBound({
            origin: Option.none(),
            objective: "Ship the next one",
            criteria: [criterion(C2, modelJudge)],
          })
        ),
        Story.state(goal, { status: "active", objective: "Ship the next one" })
      ).pipe(withFrozenClock)
  );

  it.effect("refuses a lifecycle change on a thread with no goal", () =>
    story(
      asDevice,
      Story.when(new PauseGoal({ threadId: T1 })),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      Story.when(new ResumeGoal({ threadId: T1 })),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      Story.when(new ClearGoal({ threadId: T1 })),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      committed(goal)
    ).pipe(withFrozenClock)
  );

  it.effect("lets a peer brain pause only a goal its own thread bound", () =>
    story(
      Story.given(goal, bound),
      asPeer,
      Story.when(new PauseGoal({ threadId: T1 })),
      Story.rejected(new Forbidden({ reason: "peer_scope" })),
      Story.when(new ClearGoal({ threadId: T1 })),
      Story.rejected(new Forbidden({ reason: "peer_scope" })),
      committed(goal),
      Story.given(
        Goal.ref(T2),
        new GoalBound({
          origin: Option.some(PEER),
          objective: "Ship it",
          criteria: [criterion(C1)],
        })
      ),
      Story.when(new PauseGoal({ threadId: T2 })),
      committed(Goal.ref(T2), new GoalPaused())
    ).pipe(withFrozenClock)
  );
});

describe("a judge run on a paused or cleared goal", () => {
  it.effect(
    "refuses to queue a judge run while the goal is paused, and queues it again once resumed",
    () =>
      story(
        asDevice,
        Story.given(goal, bound),
        Story.when(new PauseGoal({ threadId: T1 })),
        committed(goal, new GoalPaused()),
        Story.when(queue(J1)),
        Story.rejected(new GoalInactive({ threadId: T1, status: "paused" })),
        committed(goal),
        Story.when(new ResumeGoal({ threadId: T1 })),
        committed(goal, new GoalResumed()),
        Story.when(queue(J1)),
        committed(
          goal,
          new JudgeRunQueued({ judgeRunId: J1, criterionId: C3 }),
          new VerdictRecorded({
            criterionId: C3,
            state: "not_met",
            verdict: {
              ok: false,
              judge: "command",
              judgeRunId: Option.some(J1),
              evidence: {
                exitCode: Option.some(1),
                outputTail: Option.none(),
                commit: Option.none(),
                model: Option.none(),
                note: Option.none(),
              },
              at: CLOCK_START,
            },
          })
        )
      ).pipe(withFrozenClock)
  );

  it.effect(
    "drops the runs still queued when the goal is cleared, so their late verdicts are not recorded",
    () =>
      story(
        asDevice,
        Story.given(
          goal,
          bound,
          new JudgeRunQueued({ judgeRunId: J1, criterionId: C3 })
        ),
        Story.when(new ClearGoal({ threadId: T1 })),
        committed(goal, new GoalCleared()),
        Story.state(goal, (state) => {
          expect(
            state._tag === "Bound" && state.judgeRuns.map((run) => run.status)
          ).toStrictEqual(["superseded"]);
        }),
        Story.when(queue(J2)),
        Story.rejected(new GoalInactive({ threadId: T1, status: "cleared" })),
        Story.when(
          new RecordVerdict({
            threadId: T1,
            criterionId: C3,
            verdict: commandVerdict(J1),
          })
        ),
        committed(goal),
        Story.state(goal, (state) => {
          expect(
            state._tag === "Bound" && state.criteria.map((c) => c.state)
          ).toStrictEqual(["pending", "pending", "pending"]);
        })
      ).pipe(withFrozenClock)
  );
});

describe("the goal panel's status and spend since binding", () => {
  it.effect(
    "counts what the thread spent and how long its runs worked from the binding on, and stops counting once cleared",
    () =>
      story(
        asDevice,
        Story.given(
          Thread.ref(T1),
          startedAt(R1, -10),
          settledAt(R1, -5, spentOf(1000, 20_000))
        ),
        Story.given(goal, bound),
        Story.view(GoalPanelView, goal, {
          status: "active",
          spentSinceBound: spentOf(0, 0),
          workedMillisSinceBound: 0,
        }),
        Story.given(
          Thread.ref(T1),
          startedAt(R2, 1),
          settledAt(R2, 4, spentOf(1500, 26_000))
        ),
        Story.view(GoalPanelView, goal, {
          status: "active",
          spentSinceBound: spentOf(500, 6000),
          workedMillisSinceBound: 3 * 60_000,
        }),
        Story.given(goal, new GoalPaused()),
        Story.view(GoalPanelView, goal, { status: "paused" }),
        Story.given(goal, new GoalCleared()),
        Story.given(
          Thread.ref(T1),
          startedAt(R1, 10),
          settledAt(R1, 20, spentOf(9000, 90_000))
        ),
        Story.view(GoalPanelView, goal, {
          status: "cleared",
          spentSinceBound: spentOf(500, 6000),
          workedMillisSinceBound: 3 * 60_000,
        })
      ).pipe(withFrozenClock)
  );

  it.effect("reads met once every criterion is met", () =>
    story(
      asDevice,
      Story.given(
        goal,
        new GoalBound({
          origin: Option.none(),
          objective: "Ship it",
          criteria: [criterion(C1)],
        })
      ),
      Story.view(GoalPanelView, goal, { status: "active" }),
      Story.given(
        goal,
        new VerdictRecorded({
          criterionId: C1,
          state: "met",
          verdict: { ...commandVerdict(J1), judge: "user" },
        })
      ),
      Story.view(GoalPanelView, goal, { status: "met" })
    ).pipe(withFrozenClock)
  );

  it.effect("drops a cleared goal from the thread's sidebar row", () =>
    story(
      asDevice,
      Story.given(
        Project.ref(P1),
        new ProjectAdded({
          title: "Garden",
          root: "/srv/garden",
          isScratch: false,
        })
      ),
      Story.given(Thread.ref(T1), ...launchedHistory(requestLaunch(T1, P1))),
      Story.given(goal, bound),
      Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
        expect(sidebar.goals.map((shown) => shown.threadId)).toStrictEqual([
          T1,
        ]);
      }),
      Story.given(goal, new GoalCleared()),
      Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
        expect(sidebar.goals).toStrictEqual([]);
      })
    ).pipe(withFrozenClock)
  );
});

describe("a goal kept before pause and clear", () => {
  it.effect("reads as active", () =>
    Effect.gen(function* () {
      const codec = Schema.toCodecJson(GoalState);
      const kept: Array<GoalState> = [];

      yield* story(
        Story.given(goal, bound),
        Story.state(goal, (state) => {
          kept.push(state);
        })
      ).pipe(withFrozenClock);

      const encoded = yield* Schema.encodeUnknownEffect(codec)(kept[0]);
      const entries = Predicate.isObject(encoded)
        ? Object.entries(encoded)
        : [];
      const read = yield* Schema.decodeUnknownEffect(codec)(
        Object.fromEntries(entries.filter(([key]) => key !== "status"))
      );

      expect(read._tag === "Bound" && read.status).toBe("active");
    })
  );
});
