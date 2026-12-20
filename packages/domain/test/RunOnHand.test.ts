import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Schema } from "effect";

import {
  Capacity,
  SlotReleased,
  SlotReserved,
} from "../src/aggregates/Capacity.ts";
import { Hand, HandRegistered } from "../src/aggregates/Hand.ts";
import {
  CloseHandRun,
  HandRunClosed,
  RecordHandLink,
  RecordHandStop,
  RecordRunState,
  RequestStop,
  RunCorrected,
  RunLinkFound,
  RunLinkLost,
  RunSettled,
  RunStopping,
  StopRequested,
  launchRunId,
  Thread,
  ThreadArchived,
  threadRunOnHand,
  ThreadState,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import type { HandCorrection, ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import { NO_RUN_OUTCOME } from "../src/Ports.ts";
import {
  isNeverStarted,
  isOutcomeUnknown,
  openOnHand,
  runOnHand,
  stopAsked,
} from "../src/RunOnHand.ts";
import type {
  HandEnding,
  LostLink,
  RecordedOutcome,
  RunOnHand,
} from "../src/RunOnHand.ts";
import { addSpend, HandName, HandPath, NOTHING_SPENT } from "../src/Types.ts";
import type { HandFolder } from "../src/Types.ts";
import { MachinesView, threadsHolding } from "../src/views/MachinesView.ts";
import { ThreadIndexView } from "../src/views/ThreadIndexView.ts";
import {
  autoWakeCounted,
  CHILD,
  launchRequestedBy,
  launchSpec,
  launchedHistory,
  P1,
  R1,
  receiptOf,
  requestLaunch,
  runStarted,
  STORY_START,
  subagentOf,
  systemActor,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";
import type { PortScript } from "./TestPorts.ts";

const asSystemActor = Story.provide(CurrentActor, systemActor);

const MAC = HandName.make("mac");

const PLACE: HandFolder = {
  _tag: "HandFolder",
  hand: MAC,
  folder: HandPath.make("/Users/u/cairn"),
};

const child = Thread.ref(CHILD);

const parent = Thread.ref(T1);

const LATER = DateTime.add(STORY_START, { minutes: 20 });

const history = launchedHistory(requestLaunch(T1));

const placed = launchRequestedBy(
  requestLaunch(CHILD, P1, launchSpec(), Option.some(subagentOf(T1))),
  Option.none(),
  Option.none(),
  PLACE
);

const UNKNOWN: RecordedOutcome = {
  outcome: "failed",
  errorClass: Option.some("unknown"),
  errorDetail: Option.some("Outcome unknown. mac has not answered."),
};

const COMPLETED: RecordedOutcome = {
  outcome: "completed",
  errorClass: Option.none(),
  errorDetail: Option.none(),
};

const STOPPED: RecordedOutcome = {
  outcome: "stopped",
  errorClass: Option.none(),
  errorDetail: Option.none(),
};

const settles = (
  said: RecordedOutcome,
  ending: HandEnding,
  leftover = false
) => {
  const about = {
    at: STORY_START,
    ...said,
    receipt: receiptOf(10, 0),
  };
  const settling = { ending, leftover };

  return [
    Story.when(
      new RecordRunState({
        threadId: CHILD,
        runId: R1,
        report: { _tag: "SettledOnHand", ...about, settling },
      })
    ),
    committed(
      child,
      new RunSettled({
        ...about,
        runId: R1,
        spentAfter: addSpend(NOTHING_SPENT, about.receipt),
        continuedBy: Option.none(),
        onHand: Option.some(settling),
      })
    ),
    committed(parent, autoWakeCounted(1)),
  ] as const;
};

const COMPLETED_AFTER_ALL: HandCorrection = {
  ...COMPLETED,
  ending: "confirmed",
  was: { ...UNKNOWN, ending: "unknown", recordedAt: Option.none() },
};

const closing = (correction: Option.Option<HandCorrection>) =>
  Story.when(
    new CloseHandRun({
      threadId: CHILD,
      runId: R1,
      at: LATER,
      by: "hand",
      correction,
    })
  );

const closed = new HandRunClosed({ runId: R1, by: "hand" });

const corrected = new RunCorrected({
  runId: R1,
  at: LATER,
  ...COMPLETED,
  ending: "confirmed",
  was: {
    ...UNKNOWN,
    ending: "unknown",
    recordedAt: Option.some(STORY_START),
  },
});

const LOST: LostLink = {
  since: STORY_START,
  detail: "no route to host",
  asked: true,
};

const linkNow = (lost: Option.Option<LostLink>) =>
  Story.when(new RecordHandLink({ threadId: CHILD, runId: R1, lost }));

const lostNow = (lost: LostLink) => new RunLinkLost({ runId: R1, lost });

const standingOf = (state: ThreadState): RunOnHand => {
  const onHand = state._tag === "Thread" ? runOnHand(state.run) : Option.none();

  return Option.getOrThrow(onHand);
};

const open = (script: Partial<PortScript> = {}) => {
  const { story, ports } = cairnStory(script);
  const given = [
    asSystemActor,
    Story.given(parent, ...history),
    Story.given(child, placed, runStarted(R1)),
  ] as const;

  return { story, ports, given };
};

const notesIn = (ports: ReturnType<typeof open>["ports"]) =>
  ports
    .callsOf("Note")
    .flatMap(({ delivery }) =>
      delivery.note._tag === "Settlement"
        ? [{ requestId: delivery.requestId, note: delivery.note }]
        : []
    );

describe("a run on a hand, as its thread records it", () => {
  it.effect("tells a stop asked for from one the hand confirmed", () => {
    const { story, given } = open();

    return story(
      ...given,
      Story.state(child, (state) => {
        expect(standingOf(state)).toMatchObject({ hand: MAC, stop: "none" });
      }),
      Story.when(new RequestStop({ threadId: CHILD, subagents: "stop" })),
      committed(
        child,
        new StopRequested({ subagents: "stop" }),
        new WakeHeld({})
      ),
      Story.state(child, (state) => {
        expect(state).toMatchObject({ run: { activity: "working" } });
        expect(standingOf(state).stop).toBe("requested");
      }),
      ...settles(STOPPED, "confirmed"),
      Story.state(child, (state) => {
        expect(state).toMatchObject({ run: { activity: "stopped" } });
        expect(standingOf(state)).toMatchObject({
          stop: "confirmed",
          ending: Option.some("confirmed"),
        });
      })
    ).pipe(withFrozenClock);
  });

  it.effect(
    "keeps since when the hand is out of reach, and forgets it once the hand is heard",
    () => {
      const { story, given } = open();

      return story(
        ...given,
        linkNow(Option.some(LOST)),
        committed(child, lostNow(LOST)),
        linkNow(Option.some({ ...LOST, since: LATER })),
        committed(child),
        linkNow(Option.some({ ...LOST, since: LATER, detail: "timed out" })),
        committed(child, lostNow({ ...LOST, detail: "timed out" })),
        Story.state(child, (state) => {
          expect(standingOf(state).linkLost).toStrictEqual(
            Option.some({ ...LOST, detail: "timed out" })
          );
        }),
        linkNow(Option.none()),
        committed(child, new RunLinkFound({ runId: R1 })),
        Story.state(child, (state) => {
          expect(standingOf(state).linkLost).toStrictEqual(Option.none());
        }),
        ...settles(COMPLETED, "confirmed"),
        linkNow(Option.some(LOST)),
        committed(child)
      ).pipe(withFrozenClock);
    }
  );

  it.effect.each([
    ["an ordinary failure", "provider_error", "confirmed", [false, false]],
    ["an unknown outcome", "unknown", "unknown", [true, false]],
    ["a run never started", "transport_error", "never_started", [false, true]],
  ] as const)("tells %s apart", ([, errorClass, ending, expected]) => {
    const { story, given } = open();

    return story(
      ...given,
      ...settles(
        {
          outcome: "failed",
          errorClass: Option.some(errorClass),
          errorDetail: Option.none(),
        },
        ending
      ),
      Story.state(child, (state) => {
        expect(
          state._tag === "Thread"
            ? [
                state.run.activity,
                isOutcomeUnknown(state.run),
                isNeverStarted(state.run),
              ]
            : []
        ).toStrictEqual(["failed", ...expected]);
      })
    ).pipe(withFrozenClock);
  });
});

describe("a late word from a hand", () => {
  it.effect(
    "corrects the outcome and tells the captain once, freeing no slot and adding no spend",
    () =>
      Effect.gen(function* () {
        const capacity = Capacity.ref(BRAIN_KEY);
        const reserved = new SlotReserved({ threadId: CHILD });
        const { story, ports, given } = open({
          outcomes: [
            [
              CHILD,
              {
                ...NO_RUN_OUTCOME,
                summary: Option.some({
                  text: "Tests pass",
                  from: "last_message" as const,
                  status: Option.none(),
                  truncated: false,
                }),
                changes: Option.some({
                  text: "+done",
                  truncated: false,
                  elsewhere: [],
                }),
              },
            ],
          ],
        });

        yield* story(
          ...given,
          Story.given(capacity, reserved),
          ...settles(UNKNOWN, "unknown", true),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          Story.state(child, (state) => {
            expect(standingOf(state)).toMatchObject({
              ending: Option.some("unknown"),
              leftover: true,
              correction: Option.none(),
            });
          }),
          Story.given(capacity, reserved),
          closing(Option.some(COMPLETED_AFTER_ALL)),
          committed(child, corrected, closed),
          committed(parent, autoWakeCounted(2)),
          committed(capacity),
          closing(Option.some(COMPLETED_AFTER_ALL)),
          committed(child, closed),
          committed(parent),
          Story.state(child, (state) => {
            expect(state).toMatchObject({
              run: { activity: "idle", endedAt: Option.some(LATER) },
              spent: { tokens: 10 },
            });
            expect(standingOf(state)).toMatchObject({
              ending: Option.some("confirmed"),
              leftover: false,
              correction: Option.some({ at: LATER, was: corrected.was }),
            });
          })
        ).pipe(withFrozenClock);

        const notes = notesIn(ports);

        expect(
          notes.map(({ requestId, note }) => [
            requestId,
            note.outcome,
            Option.isSome(note.corrects),
          ])
        ).toStrictEqual([
          [`settle:${CHILD}:${R1}`, "failed", false],
          [`correct:${CHILD}:${R1}`, "completed", true],
        ]);
        expect(notes[1]?.note).toMatchObject({
          summary: { value: { text: "Tests pass" } },
          changes: { value: { text: "+done" } },
          handEnding: Option.some("confirmed"),
        });
        expect([
          ...ports.callsOf("HandBegin"),
          ...ports.callsOf("Submit"),
        ]).toStrictEqual([]);
      })
  );

  it.effect(
    "only closes the run when the hand says what was recorded already",
    () =>
      Effect.gen(function* () {
        const { story, ports, given } = open();

        yield* story(
          ...given,
          ...settles(COMPLETED, "confirmed", true),
          closing(Option.some(COMPLETED_AFTER_ALL)),
          committed(child, closed),
          Story.state(child, (state) => {
            expect(standingOf(state)).toMatchObject({
              leftover: false,
              correction: Option.none(),
            });
          })
        ).pipe(withFrozenClock);
        expect(notesIn(ports)).toHaveLength(1);
      })
  );

  it.effect(
    "corrects an unknown outcome to one that never started, and tells the captain so",
    () =>
      Effect.gen(function* () {
        const { story, ports, given } = open();
        const refused: RecordedOutcome = {
          outcome: "failed",
          errorClass: Option.some("provider_error"),
          errorDetail: Option.some("Another run is working there."),
        };

        yield* story(
          ...given,
          ...settles(UNKNOWN, "unknown", true),
          closing(
            Option.some({
              ...COMPLETED_AFTER_ALL,
              ...refused,
              ending: "never_started",
            })
          ),
          committed(
            child,
            new RunCorrected({
              runId: R1,
              at: LATER,
              ...refused,
              ending: "never_started",
              was: corrected.was,
            }),
            closed
          ),
          committed(parent, autoWakeCounted(2)),
          Story.state(child, (state) => {
            expect(standingOf(state)).toMatchObject({
              ending: Option.some("never_started"),
              stop: "none",
            });
          })
        ).pipe(withFrozenClock);

        expect(notesIn(ports).map(({ note }) => note.handEnding)).toStrictEqual(
          [Option.some("unknown"), Option.some("never_started")]
        );
      })
  );

  it.effect("names the machine in a settlement by its title", () =>
    Effect.gen(function* () {
      const { story, ports, given } = open();

      yield* story(
        ...given,
        Story.given(
          Hand.ref(MAC),
          new HandRegistered({
            title: "MacBook Pro",
            config: {
              host: "mac",
              runtime: "/opt/bun",
              agent: "/opt/codex",
              home: ".cairn",
            },
          })
        ),
        ...settles(COMPLETED, "confirmed")
      ).pipe(withFrozenClock);

      expect(notesIn(ports).map(({ note }) => note.handTitle)).toStrictEqual([
        "MacBook Pro",
      ]);
    })
  );

  it.effect("says nothing to a captain that is archived", () =>
    Effect.gen(function* () {
      const { story, ports, given } = open();

      yield* story(
        ...given,
        ...settles(UNKNOWN, "unknown", true),
        Story.given(parent, new ThreadArchived({})),
        closing(Option.some(COMPLETED_AFTER_ALL)),
        committed(child, corrected, closed),
        committed(parent)
      ).pipe(withFrozenClock);

      expect(
        notesIn(ports).map(({ note }) => Option.isSome(note.corrects))
      ).toStrictEqual([false]);
    })
  );
});

const seeing = (working: number, unconfirmed: number) =>
  Story.view(MachinesView, BRAIN_KEY, (view) => {
    const held = threadsHolding(view, MAC);

    expect([held.working.length, held.unconfirmed.length]).toStrictEqual([
      working,
      unconfirmed,
    ]);
    expect(threadsHolding(view, HandName.make("other")).working).toStrictEqual(
      []
    );
  });

describe("what a hand still holds", () => {
  it.effect(
    "counts a thread from its launch, then an end the hand has not confirmed, then nothing",
    () => {
      const { story } = cairnStory();
      return story(
        asSystemActor,
        Story.given(parent, ...history),
        Story.given(child, placed),
        seeing(1, 0),
        Story.given(child, runStarted(R1)),
        ...settles(UNKNOWN, "unknown", true),
        seeing(0, 1),
        closing(Option.none()),
        committed(child, closed),
        seeing(0, 0)
      ).pipe(withFrozenClock);
    }
  );
});

const encodeSettled = Schema.encodeSync(RunSettled);

const decodeSettled = Schema.decodeSync(RunSettled);

const keptBeforeEndings = (
  runId: RunSettled["runId"],
  outcome: RecordedOutcome["outcome"],
  errorClass: RecordedOutcome["errorClass"]
): RunSettled => {
  const { onHand: _since, ...kept } = encodeSettled(
    new RunSettled({
      runId,
      at: STORY_START,
      outcome,
      errorClass,
      errorDetail: Option.none(),
      receipt: receiptOf(10, 0),
      spentAfter: addSpend(NOTHING_SPENT, receiptOf(10, 0)),
      continuedBy: Option.none(),
    })
  );

  return decodeSettled(kept);
};

const encodeState = Schema.encodeSync(ThreadState);

const decodeState = Schema.decodeSync(ThreadState);

const keptWithoutPlace = (thread: ThreadRecord): ThreadRecord => {
  const encoded = encodeState(thread);

  if (encoded._tag !== "Thread") {
    return thread;
  }

  const { onHand: _since, ...run } = encoded.run;
  const kept = decodeState({ ...encoded, run });

  return kept._tag === "Thread" ? kept : thread;
};

describe("runs kept before a hand thread recorded how its end is known", () => {
  it.effect.each([
    ["a completed run", R1, "completed", null, "confirmed"],
    ["a stopped run", R1, "stopped", null, "confirmed"],
    ["an outcome that was unknown", R1, "failed", "unknown", "unknown"],
    ["an ordinary failure", R1, "failed", "provider_error", "confirmed"],
    [
      "a launch that failed",
      launchRunId(CHILD),
      "failed",
      "unknown",
      "never_started",
    ],
  ] as const)(
    "reads %s as it was",
    ([, runId, outcome, errorClass, ending]) => {
      const { story } = cairnStory();
      const reads = (state: ThreadState) => {
        expect(standingOf(state)).toMatchObject({
          hand: MAC,
          ending: Option.some(ending),
          leftover: false,
        });

        if (state._tag === "Thread") {
          const kept = keptWithoutPlace(state);

          expect([
            isNeverStarted(state.run),
            isOutcomeUnknown(state.run),
          ]).toStrictEqual([ending === "never_started", ending === "unknown"]);
          expect(runOnHand(kept.run)).toStrictEqual(Option.none());
          expect(threadRunOnHand(CHILD, kept)).toStrictEqual(
            runOnHand(state.run)
          );
        }
      };

      return story(
        asSystemActor,
        Story.given(parent, ...history),
        Story.given(
          child,
          placed,
          ...(runId === R1 ? [runStarted(R1)] : []),
          keptBeforeEndings(runId, outcome, Option.fromNullOr(errorClass))
        ),
        Story.state(child, reads),
        Story.view(ThreadIndexView, child, reads),
        seeing(0, 0)
      ).pipe(withFrozenClock);
    }
  );
});

const stopOn = (thread: ThreadRecord) =>
  Thread.definition.evolve.StopRequested(
    keptWithoutPlace(thread),
    new StopRequested({ subagents: "stop" }),
    {
      id: CHILD,
      stream: `Thread/${CHILD}`,
      seq: 9,
      at: LATER,
      commandId: "c-stop",
      correlationId: "c-stop",
    }
  );

describe("a stop asked for on a hand thread kept before runs on hands were recorded", () => {
  it.effect("records the stop as asked for on the run", () => {
    const { story, given } = open();
    return story(
      ...given,
      Story.state(child, (state) => {
        const stopped = state._tag === "Thread" ? stopOn(state) : state;

        expect(
          stopped._tag === "Thread" ? runOnHand(stopped.run) : null
        ).toStrictEqual(Option.some({ ...openOnHand(MAC), stop: "requested" }));
      })
    ).pipe(withFrozenClock);
  });
});

describe("a stop already asked for on a hand", () => {
  it.effect("shows however it was asked, and not before", () => {
    const { story, given } = open();
    const asked = (wanted: boolean) =>
      Story.state(child, (state) => {
        expect(state._tag === "Thread" && stopAsked(state)).toBe(wanted);
      });

    return story(
      ...given,
      asked(false),
      Story.when(new RecordHandStop({ threadId: CHILD, runId: R1 })),
      committed(child, new RunStopping({ runId: R1 })),
      asked(true),
      Story.state(child, (state) => {
        expect(state).toMatchObject({ stopRequested: false });
      }),
      ...settles(STOPPED, "confirmed"),
      asked(false)
    ).pipe(withFrozenClock);
  });
});
