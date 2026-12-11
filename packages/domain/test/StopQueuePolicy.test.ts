import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  ArchiveThread,
  RequestStop,
  StopRequested,
  Thread,
  ThreadArchived,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { ExecuteStop } from "../src/policies/ExecuteStop.ts";
import {
  deviceActor,
  launchedHistory,
  R1,
  requestLaunch,
  runStarted,
  systemActor,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const t1 = Thread.ref(T1);

const working = [...launchedHistory(requestLaunch(T1)), runStarted(R1)];

describe(ExecuteStop, () => {
  it.effect("keeps the thread's queue held when the user stops it", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.provide(CurrentActor, deviceActor),
        Story.given(t1, ...working),
        Story.when(new RequestStop({ threadId: T1, subagents: "keep" })),
        committed(t1, new StopRequested({ subagents: "keep" }))
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("Abort").map((call) => [call.threadId, call.scope])
      ).toStrictEqual([[T1, { _tag: "Conversation", keepQueue: true }]]);
    })
  );

  it.effect("drops the thread's queue when the thread is archived", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.provide(CurrentActor, systemActor),
        Story.given(t1, ...working),
        Story.when(new ArchiveThread({ threadId: T1 })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        )
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("Abort").map((call) => [call.threadId, call.scope])
      ).toStrictEqual([[T1, { _tag: "Conversation", keepQueue: false }]]);
    })
  );
});
