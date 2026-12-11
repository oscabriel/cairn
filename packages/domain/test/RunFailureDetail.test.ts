import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  RecordRunState,
  RunSettled,
  Thread,
  ThreadState,
} from "../src/aggregates/Thread.ts";
import { NOTHING_SPENT } from "../src/Types.ts";
import {
  launchedHistory,
  receiptOf,
  R1,
  R2,
  requestLaunch,
  runStarted,
  STORY_START,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const t1 = Thread.ref(T1);

const t1Launched = launchedHistory(requestLaunch(T1));

const PROVIDER_WORDS = "invalid_request_error: the model turned this away";

const failedWith = (detail: Option.Option<string>) =>
  new RecordRunState({
    threadId: T1,
    runId: R1,
    report: {
      _tag: "Settled",
      at: STORY_START,
      outcome: "failed",
      errorClass: Option.some("provider_error"),
      errorDetail: detail,
      receipt: receiptOf(0, 0),
      continuedBy: Option.none(),
    },
  });

const settledWith = (detail: Option.Option<string>) =>
  new RunSettled({
    runId: R1,
    at: STORY_START,
    outcome: "failed",
    errorClass: Option.some("provider_error"),
    errorDetail: detail,
    receipt: receiptOf(0, 0),
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

const runOf = (state: ThreadState) =>
  state._tag === "Thread"
    ? Option.some([state.run.activity, state.run.errorDetail] as const)
    : Option.none();

const SettledJson = Schema.toCodecJson(RunSettled);

const ThreadStateJson = Schema.toCodecJson(ThreadState);

const entriesOf = (json: unknown): ReadonlyArray<[string, unknown]> =>
  Predicate.isObject(json) ? Object.entries(json) : [];

const withoutKey = (json: unknown, key: string): unknown =>
  Object.fromEntries(entriesOf(json).filter(([stored]) => stored !== key));

const withRunWithout = (json: unknown, key: string): unknown =>
  Object.fromEntries(
    entriesOf(json).map(([stored, value]) =>
      stored === "run" ? [stored, withoutKey(value, key)] : [stored, value]
    )
  );

describe("a failed run's own words", () => {
  it.effect(
    "keeps the provider's words on the thread's run until the next run starts",
    () =>
      story(
        Story.given(t1, ...t1Launched, runStarted(R1)),
        Story.when(failedWith(Option.some(PROVIDER_WORDS))),
        committed(t1, settledWith(Option.some(PROVIDER_WORDS))),
        Story.state(t1, (state) => {
          expect(runOf(state)).toStrictEqual(
            Option.some(["failed", Option.some(PROVIDER_WORDS)])
          );
        }),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R2,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R2)),
        Story.state(t1, (state) => {
          expect(runOf(state)).toStrictEqual(
            Option.some(["working", Option.none()])
          );
        })
      ).pipe(withFrozenClock)
  );

  it.effect("reads a settlement and a thread kept before run details", () =>
    Effect.gen(function* () {
      const settled = settledWith(Option.some(PROVIDER_WORDS));
      const storedSettled = yield* Schema.encodeEffect(SettledJson)(settled);
      const keptSettled = yield* Schema.decodeUnknownEffect(SettledJson)(
        withoutKey(storedSettled, "errorDetail")
      );

      expect(keptSettled).toStrictEqual(settledWith(Option.none()));

      const kept: Array<ThreadState> = [];

      yield* story(
        Story.given(t1, ...t1Launched, runStarted(R1), settled),
        Story.state(t1, (state) => {
          kept.push(state);
        })
      ).pipe(withFrozenClock);

      const state = Option.getOrThrow(Option.fromNullishOr(kept[0]));
      const storedThread = yield* Schema.encodeEffect(ThreadStateJson)(state);
      const keptThread = yield* Schema.decodeUnknownEffect(ThreadStateJson)(
        withRunWithout(storedThread, "errorDetail")
      );

      expect(runOf(keptThread)).toStrictEqual(
        Option.some(["failed", Option.none()])
      );
    })
  );

  it.effect(
    "takes a settled report sent without the field as one with no words",
    () =>
      story(
        Story.given(t1, ...t1Launched, runStarted(R1)),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: {
              _tag: "Settled",
              at: STORY_START,
              outcome: "failed",
              errorClass: Option.some("provider_error"),
              receipt: receiptOf(0, 0),
              continuedBy: Option.none(),
            },
          })
        ),
        committed(t1, settledWith(Option.none()))
      ).pipe(withFrozenClock)
  );
});
