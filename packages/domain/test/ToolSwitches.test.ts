import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Predicate, Schema } from "effect";

import {
  SetToolSwitches,
  Thread,
  ThreadNotLaunched,
  ThreadState,
  ToolSwitchesChanged,
} from "../src/aggregates/Thread.ts";
import type { ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { ApplyToolSwitches } from "../src/policies/ApplyToolSwitches.ts";
import {
  deviceActor,
  launchedHistory,
  launchRequestedBy,
  PEER,
  requestLaunch,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const t1 = Thread.ref(T1);

const launched = launchedHistory(requestLaunch(T1));

const switchesOff = (...disabledSkills: ReadonlyArray<string>) => ({
  disabledSkills,
});

describe(ApplyToolSwitches, () => {
  it.effect(
    "records the skills switched off on a launched thread and carries them to the conversation",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launched),
          Story.when(
            new SetToolSwitches({
              threadId: T1,
              toolSwitches: switchesOff("review", "deploy", "review"),
            })
          ),
          committed(
            t1,
            new ToolSwitchesChanged({
              toolSwitches: switchesOff("deploy", "review"),
            })
          ),
          Story.state(t1, { toolSwitches: switchesOff("deploy", "review") }),
          Story.when(
            new SetToolSwitches({ threadId: T1, toolSwitches: switchesOff() })
          ),
          committed(
            t1,
            new ToolSwitchesChanged({ toolSwitches: switchesOff() })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetToolSwitches").map((call) => call.choice)
        ).toStrictEqual([
          { threadId: T1, toolSwitches: switchesOff("deploy", "review") },
          { threadId: T1, toolSwitches: switchesOff() },
        ]);
      })
  );

  it.effect("records nothing when the switches are already set that way", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, ...launched),
        Story.when(
          new SetToolSwitches({ threadId: T1, toolSwitches: switchesOff() })
        ),
        Story.state(t1, { toolSwitches: switchesOff() })
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetToolSwitches")).toStrictEqual([]);
    })
  );

  it.effect("refuses switches before the thread has a conversation", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, launchRequestedBy(requestLaunch(T1))),
        Story.when(
          new SetToolSwitches({
            threadId: T1,
            toolSwitches: switchesOff("review"),
          })
        ),
        Story.rejected(new ThreadNotLaunched({ threadId: T1 }))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetToolSwitches")).toStrictEqual([]);
    })
  );

  it.effect("leaves the conversation of a thread a peer brain runs alone", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({ placements: [[T1, PEER]] });

      yield* story(
        asDevice,
        Story.given(t1, ...launched),
        Story.when(
          new SetToolSwitches({
            threadId: T1,
            toolSwitches: switchesOff("review"),
          })
        ),
        committed(
          t1,
          new ToolSwitchesChanged({ toolSwitches: switchesOff("review") })
        )
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetToolSwitches")).toStrictEqual([]);
    })
  );

  it.effect("reads a thread kept before tool switches with every tool on", () =>
    Effect.gen(function* () {
      const kept: Array<ThreadRecord> = [];

      yield* cairnStory()
        .story(
          asDevice,
          Story.given(t1, ...launched),
          Story.state(t1, (state) => {
            if (state._tag === "Thread") {
              kept.push(state);
            }
          })
        )
        .pipe(withFrozenClock);

      const codec = Schema.toCodecJson(ThreadState);
      const [state] = kept;

      expect(state).toBeDefined();

      const encoded = yield* Schema.encodeUnknownEffect(codec)(state);
      const entries = Predicate.isObject(encoded)
        ? Object.entries(encoded)
        : [];
      const read = yield* Schema.decodeUnknownEffect(codec)(
        Object.fromEntries(entries.filter(([key]) => key !== "toolSwitches"))
      );

      expect([Object.fromEntries(entries).toolSwitches, read]).toStrictEqual([
        { disabledSkills: [] },
        state,
      ]);
    })
  );
});
