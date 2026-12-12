import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Duration, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  IdleCompactionDue,
  RecordRunState,
  Thread,
} from "../src/aggregates/Thread.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import type { RunId, ThreadId } from "../src/Ids.ts";
import { IdleCompactionEnabled } from "../src/policies/IdleCompaction.ts";
import { ModelSpec } from "../src/Types.ts";
import type { RunOutcome } from "../src/Types.ts";
import {
  launchedHistory,
  launchSpec,
  NO_SPEND,
  R1,
  R2,
  requestLaunch,
  runSettled,
  runStarted,
  SONNET,
  STORY_START,
  T1,
} from "./Fixtures.ts";
import {
  calmPorts,
  cairnStory,
  committed,
  makeTestPorts,
} from "./TestPorts.ts";
import type { PortScript } from "./TestPorts.ts";

const BRIDGE_OPUS = ModelSpec.make("claude-bridge/claude-opus-4-6:high");

const CACHE_DUE = Duration.minutes(58);

const t1 = Thread.ref(T1);

const launchedOn = (model: ModelSpec) =>
  launchedHistory(
    requestLaunch(T1, undefined, launchSpec({ model: Option.some(model) }))
  );

const settle = (threadId: ThreadId, runId: RunId, outcome: RunOutcome) =>
  new RecordRunState({
    threadId,
    runId,
    report: {
      _tag: "Settled",
      at: STORY_START,
      outcome,
      errorClass: Option.none(),
      receipt: NO_SPEND,
      continuedBy: Option.none(),
    },
  });

const start = (threadId: ThreadId, runId: RunId) =>
  new RecordRunState({
    threadId,
    runId,
    report: { _tag: "Started", at: STORY_START },
  });

const atStoryStart = TestClock.setTime(DateTime.toEpochMillis(STORY_START));

const dueIn = { idleCompactions: [[T1, CACHE_DUE] as const] };

const idleCompactionStory = (script: Partial<PortScript>) => {
  const ports = makeTestPorts({ ...calmPorts, ...script });

  return {
    story: Story.make(Cairn, {
      layer: CairnHandlers.pipe(
        Layer.provide(
          Layer.mergeAll(
            ports.layer,
            Layer.succeed(IdleCompactionEnabled, true)
          )
        )
      ),
    }),
    ports,
  };
};

describe("idle compaction", () => {
  it.effect(
    "schedules one compaction when a bridge thread completes a turn, and compacts once it comes due",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = idleCompactionStory(dueIn);

        yield* story(
          Story.given(t1, ...launchedOn(BRIDGE_OPUS), runStarted(R1)),
          Story.when(settle(T1, R1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          Story.advance("57 minutes"),
          committed(t1),
          Story.advance("1 minute"),
          committed(t1, new IdleCompactionDue({ afterRunId: R1 })),
          Story.advance("2 hours"),
          committed(t1)
        );

        expect({
          asked: ports.callsOf("IdleCompactionAt").length,
          compacted: ports.callsOf("CompactIdle"),
        }).toStrictEqual({
          asked: 1,
          compacted: [{ _tag: "CompactIdle", threadId: T1 }],
        });
      })
  );

  it.effect(
    "compacts nothing when a new run starts before the compaction comes due",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = idleCompactionStory(dueIn);

        yield* story(
          Story.given(t1, ...launchedOn(BRIDGE_OPUS), runStarted(R1)),
          Story.when(settle(T1, R1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          Story.advance("10 minutes"),
          Story.when(start(T1, R2)),
          committed(t1, runStarted(R2)),
          Story.advance("2 hours"),
          committed(t1)
        );

        expect(ports.callsOf("CompactIdle")).toStrictEqual([]);
      })
  );

  it.effect(
    "never schedules for a model off the bridge, a failed run, or when the brain leaves idle compaction off",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const offBridge = idleCompactionStory(dueIn);

        yield* offBridge.story(
          Story.given(t1, ...launchedOn(SONNET), runStarted(R1)),
          Story.when(settle(T1, R1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          Story.advance("2 hours"),
          committed(t1)
        );

        const failed = idleCompactionStory(dueIn);

        yield* failed.story(
          Story.given(t1, ...launchedOn(BRIDGE_OPUS), runStarted(R1)),
          Story.when(settle(T1, R1, "failed")),
          committed(
            t1,
            runSettled(R1, "failed", NO_SPEND, undefined, Option.none())
          ),
          Story.advance("2 hours"),
          committed(t1)
        );

        const off = cairnStory(dueIn);

        yield* off.story(
          Story.given(t1, ...launchedOn(BRIDGE_OPUS), runStarted(R1)),
          Story.when(settle(T1, R1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          Story.advance("2 hours"),
          committed(t1)
        );

        expect(
          [offBridge, failed, off].map(({ ports }) => [
            ports.callsOf("IdleCompactionAt").length,
            ports.callsOf("CompactIdle").length,
          ])
        ).toStrictEqual([
          [0, 0],
          [0, 0],
          [0, 0],
        ]);
      })
  );
});
