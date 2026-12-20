import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Logger, Option, Predicate, References, Schema } from "effect";

import {
  RecordRunState,
  RequestStop,
  RequestSubagentStop,
  StopRequested,
  Thread,
  ThreadLaunched,
  ThreadState,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import type {
  AttributedStop,
  RunReport,
  ThreadRecord,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { RunId } from "../src/Ids.ts";
import type { BrainId, ThreadId } from "../src/Ids.ts";
import { HarnessNote, RequestId } from "../src/Ports.ts";
import type { NoteDelivery } from "../src/Ports.ts";
import { SettleSubagentInput } from "../src/sagas/SettleSubagent.ts";
import type { RunOutcome } from "../src/Types.ts";
import {
  autoWakeCounted,
  CHILD,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  NO_SPEND,
  P1,
  PEER,
  R1,
  requestLaunch,
  runSettled,
  runStarted,
  subagentOf,
  systemActor,
  T1,
  T2,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const R2 = RunId.make("r-2");

const t1 = Thread.ref(T1);

const child = Thread.ref(CHILD);

const asSystemActor = Story.provide(CurrentActor, systemActor);

const WRONG_TURN = "It is rewriting the parser, which nobody asked for";

const childOf = (origin: Option.Option<BrainId> = Option.none()) => {
  const launch = requestLaunch(
    CHILD,
    P1,
    launchSpec({ workspace: worktree }),
    Option.some(subagentOf(T1))
  );

  return [
    launchRequestedBy(launch, origin),
    new ThreadLaunched({ workspace: launch.launch.workspace }),
  ] as const;
};

const started = (runId: RunId) =>
  new RecordRunState({
    threadId: CHILD,
    runId,
    report: { _tag: "Started", at: runStarted(runId).at },
  });

const settledReport = (outcome: RunOutcome): RunReport => ({
  _tag: "Settled",
  at: runStarted(R1).at,
  outcome,
  errorClass: Option.none(),
  errorDetail: Option.none(),
  receipt: NO_SPEND,
  continuedBy: Option.none(),
});

const settled = (outcome: RunOutcome) =>
  new RecordRunState({
    threadId: CHILD,
    runId: R1,
    report: settledReport(outcome),
  });

const stoppedBy = (parentThreadId: ThreadId) =>
  new RequestSubagentStop({
    threadId: CHILD,
    parentThreadId,
    reason: Option.some(WRONG_TURN),
  });

const stopOf = (requestedBy: Option.Option<ThreadId>) =>
  new StopRequested({
    subagents: "stop",
    reason: Option.map(requestedBy, () => WRONG_TURN),
    requestedBy,
  });

const settlementsOf = (deliveries: ReadonlyArray<NoteDelivery>) =>
  deliveries.flatMap((delivery) =>
    delivery.note._tag === "Settlement"
      ? [
          {
            outcome: delivery.note.outcome,
            parentStop: delivery.note.parentStop,
            wake: delivery.wake,
          },
        ]
      : []
  );

const withheldWakes = (logged: Array<unknown>) =>
  Logger.layer(
    [
      Logger.make((options) => {
        const annotations = options.fiber.getRef(
          References.CurrentLogAnnotations
        );

        if (annotations.event === "subagent.wake_withheld") {
          logged.push(annotations);
        }
      }),
    ],
    { mergeWithExisting: false }
  );

const storedEntries = (json: unknown): ReadonlyArray<[string, unknown]> =>
  Predicate.isObject(json) ? Object.entries(json) : [];

const readsWithout = <
  S extends Schema.Top & {
    readonly DecodingServices: never;
    readonly EncodingServices: never;
  },
>(
  schema: S,
  value: S["Type"],
  keys: ReadonlyArray<string>
): unknown => {
  const codec = Schema.toCodecJson(schema);
  const entries = storedEntries(Schema.encodeUnknownSync(codec)(value));

  expect(
    keys.filter((key) => !entries.some(([stored]) => stored === key))
  ).toStrictEqual([]);

  return Schema.decodeUnknownSync(codec)(
    Object.fromEntries(entries.filter(([key]) => !keys.includes(key)))
  );
};

describe("a parent's subagent_stop", () => {
  it.effect(
    "keeps who stopped the child and why on its record until its next run starts",
    () =>
      Effect.gen(function* () {
        const stops: Array<Option.Option<AttributedStop>> = [];
        const keep = (state: ThreadState): void => {
          if (state._tag === "Thread") {
            stops.push(state.stop);
          }
        };

        yield* cairnStory()
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(requestLaunch(T1))),
            Story.given(child, ...childOf(), runStarted(R1)),
            Story.when(stoppedBy(T1)),
            committed(child, stopOf(Option.some(T1)), new WakeHeld({})),
            Story.state(child, keep),
            Story.when(settled("stopped")),
            committed(child, runSettled(R1, "stopped", NO_SPEND)),
            Story.state(child, keep),
            Story.when(started(R2)),
            committed(child, runStarted(R2)),
            Story.state(child, keep)
          )
          .pipe(withFrozenClock);

        const attributed = Option.some({
          requestedBy: T1,
          reason: Option.some(WRONG_TURN),
        });

        expect(stops).toStrictEqual([attributed, attributed, Option.none()]);
      })
  );

  it.effect(
    "settles the child it stopped as a note with its reason, without waking the parent",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const logged: Array<unknown> = [];

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(requestLaunch(T1))),
          Story.given(child, ...childOf(), runStarted(R1)),
          Story.when(stoppedBy(T1)),
          committed(child, stopOf(Option.some(T1)), new WakeHeld({})),
          Story.when(settled("stopped")),
          committed(child, runSettled(R1, "stopped", NO_SPEND))
        ).pipe(withFrozenClock, Effect.provide(withheldWakes(logged)));

        expect(
          settlementsOf(ports.callsOf("Note").map((call) => call.delivery))
        ).toStrictEqual([
          {
            outcome: "stopped",
            parentStop: Option.some({ reason: Option.some(WRONG_TURN) }),
            wake: false,
          },
        ]);
        expect(logged).toMatchObject([
          {
            event: "subagent.wake_withheld",
            threadId: T1,
            childThreadId: CHILD,
            runId: R1,
            reason: "parent_stop",
          },
        ]);
      })
  );

  it.effect(
    "still wakes the parent for a child the user stopped, and holds it after Stop all, as before",
    () =>
      Effect.gen(function* () {
        const byUser = cairnStory();
        const byStopAll = cairnStory();

        yield* byUser
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(requestLaunch(T1))),
            Story.given(child, ...childOf(), runStarted(R1)),
            Story.when(new RequestStop({ threadId: CHILD, subagents: "stop" })),
            committed(child, stopOf(Option.none()), new WakeHeld({})),
            Story.when(settled("stopped")),
            committed(child, runSettled(R1, "stopped", NO_SPEND)),
            committed(t1, autoWakeCounted(1))
          )
          .pipe(withFrozenClock);
        yield* byStopAll
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(requestLaunch(T1))),
            Story.given(child, ...childOf(), runStarted(R1)),
            Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
            committed(t1, stopOf(Option.none()), new WakeHeld({})),
            committed(child, stopOf(Option.none()), new WakeHeld({})),
            Story.when(settled("stopped")),
            committed(child, runSettled(R1, "stopped", NO_SPEND))
          )
          .pipe(withFrozenClock);

        expect(
          [byUser, byStopAll].map(({ ports }) =>
            settlementsOf(ports.callsOf("Note").map((call) => call.delivery))
          )
        ).toStrictEqual([
          [{ outcome: "stopped", parentStop: Option.none(), wake: true }],
          [{ outcome: "stopped", parentStop: Option.none(), wake: false }],
        ]);
      })
  );

  it.effect(
    "wakes the parent as before when the stop names a thread that is not the child's parent",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const logged: Array<unknown> = [];

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(requestLaunch(T1))),
          Story.given(child, ...childOf(), runStarted(R1)),
          Story.when(stoppedBy(T2)),
          committed(child, stopOf(Option.some(T2)), new WakeHeld({})),
          Story.when(settled("stopped")),
          committed(child, runSettled(R1, "stopped", NO_SPEND)),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock, Effect.provide(withheldWakes(logged)));

        expect(
          settlementsOf(ports.callsOf("Note").map((call) => call.delivery))
        ).toStrictEqual([
          { outcome: "stopped", parentStop: Option.none(), wake: true },
        ]);
        expect(logged).toStrictEqual([]);
      })
  );

  it.effect(
    "sends the peer brain that stopped its child an unattributed settlement, since a peer's stop names no requester",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asSystemActor,
          Story.given(child, ...childOf(Option.some(PEER)), runStarted(R1)),
          Story.when(new RequestStop({ threadId: CHILD, subagents: "stop" })),
          committed(child, stopOf(Option.none()), new WakeHeld({})),
          Story.when(settled("stopped")),
          committed(child, runSettled(R1, "stopped", NO_SPEND))
        ).pipe(withFrozenClock);

        expect(
          settlementsOf(
            ports.callsOf("PeerSettle").map((call) => call.settlement.delivery)
          )
        ).toStrictEqual([
          { outcome: "stopped", parentStop: Option.none(), wake: true },
        ]);
      })
  );
});

describe("data kept before a stop named who asked for it", () => {
  it("reads a stop, a thread, a settlement input and a note kept without the new fields", () => {
    const stop = new StopRequested({
      subagents: "stop",
      reason: Option.some(WRONG_TURN),
      requestedBy: Option.some(T1),
    });
    const thread: ThreadRecord = {
      _tag: "Thread",
      projectId: P1,
      lineage: Option.some(subagentOf(T1)),
      title: Option.none(),
      titleSource: Option.none(),
      model: Option.none(),
      workspace: worktree,
      origin: Option.none(),
      modeCeiling: "full-access",
      permissions: { mode: "full-access", allow: [] },
      budget: launchSpec().budget,
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      run: {
        activity: "stopped",
        runId: Option.some(R1),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      launched: true,
      stopRequested: true,
      wakeHeld: true,
      archived: false,
      deleted: false,
      requestedAt: runStarted(R1).at,
      doneWhen: Option.none(),
      autoWakes: Option.none(),
      stop: Option.some({ requestedBy: T1, reason: Option.none() }),
      forkFrom: Option.none(),
      heldByPlanMode: Option.none(),
      limitResume: Option.none(),
      toolSwitches: { disabledSkills: [] },
    };
    const parentStop = Option.some({ reason: Option.some(WRONG_TURN) });
    const settle = {
      childThreadId: CHILD,
      runId: R1,
      lineage: subagentOf(T1),
      origin: Option.none(),
      workspace: worktree,
      outcome: "stopped" as const,
      errorClass: Option.none(),
      errorDetail: Option.none(),
      handEnding: Option.none(),
      title: Option.none(),
      doneWhen: Option.none(),
      requestId: RequestId.make("settle:child-1:r-1"),
      parentStop,
    };
    const note: HarnessNote = {
      _tag: "Settlement",
      childThreadId: CHILD,
      runId: R1,
      outcome: "stopped",
      errorClass: Option.none(),
      handEnding: Option.none(),
      corrects: Option.none(),
      check: Option.none(),
      title: Option.none(),
      workspace: Option.none(),
      summary: Option.none(),
      result: Option.none(),
      resultMissing: false,
      changes: Option.none(),
      errorDetail: Option.none(),
      wakesPaused: false,
      parentStop,
    };

    expect([
      readsWithout(StopRequested, stop, ["reason", "requestedBy"]),
      readsWithout(ThreadState, thread, ["stop"]),
      readsWithout(Schema.Struct(SettleSubagentInput), settle, ["parentStop"]),
      readsWithout(HarnessNote, note, ["parentStop"]),
    ]).toStrictEqual([
      new StopRequested({ subagents: "stop" }),
      { ...thread, stop: Option.none() },
      { ...settle, parentStop: Option.none() },
      { ...note, parentStop: Option.none() },
    ]);
  });
});
