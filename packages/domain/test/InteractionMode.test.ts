import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Predicate, Schema } from "effect";

import {
  InteractionModeChanged,
  SetInteractionMode,
  Thread,
  ThreadNotLaunched,
  ThreadState,
} from "../src/aggregates/Thread.ts";
import type { ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { ApplyInteractionMode } from "../src/policies/ApplyInteractionMode.ts";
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

describe(ApplyInteractionMode, () => {
  it.effect(
    "records plan mode on a launched thread and carries it to the conversation",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launched),
          Story.when(
            new SetInteractionMode({ threadId: T1, interaction: "plan" })
          ),
          committed(t1, new InteractionModeChanged({ interaction: "plan" })),
          Story.state(t1, { interaction: "plan" }),
          Story.when(
            new SetInteractionMode({ threadId: T1, interaction: "default" })
          ),
          committed(t1, new InteractionModeChanged({ interaction: "default" }))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetInteraction").map((call) => call.choice)
        ).toStrictEqual([
          { threadId: T1, interaction: "plan" },
          { threadId: T1, interaction: "default" },
        ]);
      })
  );

  it.effect("records nothing when the thread is already in that mode", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, ...launched),
        Story.when(
          new SetInteractionMode({ threadId: T1, interaction: "default" })
        ),
        Story.state(t1, { interaction: "default" })
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetInteraction")).toStrictEqual([]);
    })
  );

  it.effect("refuses plan mode before the thread has a conversation", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, launchRequestedBy(requestLaunch(T1))),
        Story.when(
          new SetInteractionMode({ threadId: T1, interaction: "plan" })
        ),
        Story.rejected(new ThreadNotLaunched({ threadId: T1 }))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetInteraction")).toStrictEqual([]);
    })
  );

  it.effect("sends the mode of a thread a peer brain runs to that brain", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({ placements: [[T1, PEER]] });

      yield* story(
        asDevice,
        Story.given(t1, ...launched),
        Story.when(
          new SetInteractionMode({ threadId: T1, interaction: "plan" })
        ),
        committed(t1, new InteractionModeChanged({ interaction: "plan" }))
      ).pipe(withFrozenClock);

      expect([
        ports.callsOf("SetInteraction"),
        ports.callsOf("PeerInteraction"),
      ]).toStrictEqual([
        [],
        [
          {
            _tag: "PeerInteraction",
            brainId: PEER,
            choice: { threadId: T1, interaction: "plan" },
          },
        ],
      ]);
    })
  );

  it.effect("reads a thread kept before plan mode as in the default mode", () =>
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
        Object.fromEntries(entries.filter(([key]) => key !== "interaction"))
      );

      expect([Object.fromEntries(entries).interaction, read]).toStrictEqual([
        "default",
        state,
      ]);
    })
  );
});
