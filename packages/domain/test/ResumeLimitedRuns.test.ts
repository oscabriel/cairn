import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import type { Duration } from "effect";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  PlanWindowUpdated,
  ProviderAccount,
  ProviderConnected,
} from "../src/aggregates/ProviderAccount.ts";
import {
  ArchiveThread,
  ArmLimitResume,
  DisarmLimitResume,
  LimitResumeArmed,
  LimitResumeDisarmed,
  LimitResumeDue,
  LimitResumeRequested,
  NotUsageLimited,
  RecordRunState,
  RequestStop,
  StopRequested,
  Thread,
  ThreadArchived,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import type { RunId, ThreadId } from "../src/Ids.ts";
import {
  AutoResumeLimitedRuns,
  limitResumeAt,
} from "../src/policies/ResumeLimitedRuns.ts";
import { RequestId } from "../src/Ports.ts";
import type { RunFailureClass, RunOutcome } from "../src/Types.ts";
import {
  ACCOUNT,
  autoWakeCounted,
  CHILD,
  deviceActor,
  launchedHistory,
  NO_SPEND,
  R1,
  R2,
  requestLaunch,
  runSettled,
  runStarted,
  STORY_START,
  subagentOf,
  T1,
} from "./Fixtures.ts";
import { calmPorts, committed, makeTestPorts } from "./TestPorts.ts";

const t1 = Thread.ref(T1);
const child = Thread.ref(CHILD);
const account = ProviderAccount.ref(ACCOUNT);

const asDevice = Story.provide(CurrentActor, deviceActor);

const atStoryStart = TestClock.setTime(DateTime.toEpochMillis(STORY_START));

const later = (duration: Duration.Input) =>
  DateTime.addDuration(STORY_START, duration);

const earlier = (duration: Duration.Input) =>
  DateTime.subtractDuration(STORY_START, duration);

const settle = (
  threadId: ThreadId,
  runId: RunId,
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass> = Option.none()
) =>
  new RecordRunState({
    threadId,
    runId,
    report: {
      _tag: "Settled",
      at: STORY_START,
      outcome,
      errorClass,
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

const limited = (threadId: ThreadId, runId: RunId = R1) =>
  settle(threadId, runId, "failed", Option.some("usage_limit"));

const limitedRun = (runId: RunId = R1) =>
  runSettled(runId, "failed", NO_SPEND, undefined, Option.some("usage_limit"));

const anthropicResetting = (resetsAt: DateTime.Utc) =>
  Story.given(
    account,
    new ProviderConnected({
      provider: "anthropic",
      label: "Work",
      authKind: "oauth",
      source: "pi-host",
      keyPrefix: Option.none(),
      baseUrl: Option.none(),
    }),
    new PlanWindowUpdated({
      usageReading: "read",
      planWindows: [
        {
          id: "five-hour",
          label: "5 hour",
          used: Option.some(1),
          resetsAt: Option.some(resetsAt),
          exhausted: true,
        },
      ],
    })
  );

const resumeStory = (autoResume: boolean) => {
  const ports = makeTestPorts(calmPorts);

  return {
    story: Story.make(Cairn, {
      layer: CairnHandlers.pipe(
        Layer.provide(
          Layer.mergeAll(
            ports.layer,
            Layer.succeed(AutoResumeLimitedRuns, autoResume)
          )
        )
      ),
    }),
    ports,
  };
};

const continues = (ports: ReturnType<typeof makeTestPorts>) =>
  ports.callsOf("Submit").map((call) => ({
    threadId: call.request.threadId,
    requestId: call.request.requestId,
    text: call.request.text,
  }));

const launchedT1 = launchedHistory(requestLaunch(T1));

describe("resuming a usage-limited run", () => {
  it.effect(
    "continues the run once, a minute after the exhausted plan window resets, under a request id named for the run",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(true);

        yield* story(
          anthropicResetting(later("2 hours")),
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(
            t1,
            limitedRun(),
            new LimitResumeArmed({ runId: R1, at: later("121 minutes") })
          ),
          Story.advance("2 hours"),
          committed(t1),
          Story.advance("1 minute"),
          committed(t1, new LimitResumeDue({ runId: R1 })),
          Story.state(t1, { limitResume: Option.none() }),
          Story.advance("1 day"),
          committed(t1)
        );

        expect(continues(ports)).toStrictEqual([
          {
            threadId: T1,
            requestId: RequestId.make(`limit-resume:${T1}:${R1}`),
            text: Option.none(),
          },
        ]);
      })
  );

  it.effect(
    "resumes an hour after the failure when no later reset is known",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(true);

        yield* story(
          anthropicResetting(earlier("10 minutes")),
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(
            t1,
            limitedRun(),
            new LimitResumeArmed({ runId: R1, at: later("1 hour") })
          ),
          Story.advance("59 minutes"),
          committed(t1),
          Story.advance("1 minute"),
          committed(t1, new LimitResumeDue({ runId: R1 }))
        );

        expect(continues(ports)).toHaveLength(1);
      })
  );

  it.effect(
    "resumes nothing once the user disarms it, a stop or an archive comes, or a new run starts before the reset",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const armed = new LimitResumeArmed({ runId: R1, at: later("1 hour") });
        const disarmed = resumeStory(true);

        yield* disarmed.story(
          asDevice,
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(t1, limitedRun(), armed),
          Story.when(new DisarmLimitResume({ threadId: T1 })),
          committed(t1, new LimitResumeDisarmed({ runId: R1 })),
          Story.advance("2 hours"),
          committed(t1)
        );

        const stopped = resumeStory(true);

        yield* stopped.story(
          asDevice,
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(t1, limitedRun(), armed),
          Story.when(new RequestStop({ threadId: T1, subagents: "keep" })),
          committed(
            t1,
            new StopRequested({
              subagents: "keep",
              reason: Option.none(),
              requestedBy: Option.none(),
            })
          ),
          Story.advance("2 hours"),
          committed(t1)
        );

        const archived = resumeStory(true);

        yield* archived.story(
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(t1, limitedRun(), armed),
          Story.when(new ArchiveThread({ threadId: T1 })),
          committed(
            t1,
            new StopRequested({
              subagents: "stop",
              reason: Option.none(),
              requestedBy: Option.none(),
            }),
            new WakeHeld({}),
            new ThreadArchived({})
          ),
          Story.advance("2 hours"),
          committed(t1)
        );

        const ranAgain = resumeStory(true);

        yield* ranAgain.story(
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(t1, limitedRun(), armed),
          Story.when(start(T1, R2)),
          committed(t1, runStarted(R2)),
          Story.advance("2 hours"),
          committed(t1)
        );

        expect(
          [disarmed, stopped, archived, ranAgain].map(({ ports }) =>
            continues(ports)
          )
        ).toStrictEqual([[], [], [], []]);
      })
  );

  it.effect(
    "arms nothing by itself when the brain leaves resuming off, and resumes at the reset when the user asks",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(false);

        yield* story(
          asDevice,
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(limited(T1)),
          committed(t1, limitedRun()),
          Story.advance("2 hours"),
          committed(t1),
          Story.when(new ArmLimitResume({ threadId: T1 })),
          committed(
            t1,
            new LimitResumeRequested({ runId: R1 }),
            new LimitResumeArmed({ runId: R1, at: later("1 hour") })
          ),
          committed(t1, new LimitResumeDue({ runId: R1 }))
        );

        expect(continues(ports)).toHaveLength(1);
      })
  );

  it.effect(
    "refuses to arm a thread whose last run did not fail on a usage limit, and arms none for a failure of another kind",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(true);

        yield* story(
          asDevice,
          Story.given(t1, ...launchedT1, runStarted(R1)),
          Story.when(settle(T1, R1, "failed", Option.some("provider_error"))),
          committed(
            t1,
            runSettled(
              R1,
              "failed",
              NO_SPEND,
              undefined,
              Option.some("provider_error")
            )
          ),
          Story.when(new ArmLimitResume({ threadId: T1 })),
          Story.rejected(new NotUsageLimited({ threadId: T1 })),
          Story.advance("2 hours"),
          committed(t1)
        );

        expect(continues(ports)).toStrictEqual([]);
      })
  );

  it.effect(
    "never arms a workflow node's child, which its workflow settles instead",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(true);
        const nodeLaunch = requestLaunch(
          CHILD,
          undefined,
          undefined,
          Option.some({
            parentThreadId: T1,
            rootThreadId: T1,
            relation: "workflow_node" as const,
          })
        );

        yield* story(
          Story.given(t1, ...launchedT1),
          Story.given(child, ...launchedHistory(nodeLaunch), runStarted(R1)),
          Story.when(limited(CHILD)),
          committed(child, limitedRun()),
          Story.advance("2 hours"),
          committed(child)
        );

        expect(continues(ports)).toStrictEqual([]);
      })
  );

  it.effect(
    "resumes a subagent stopped by a usage limit, whose resumed run settles and wakes its parent once",
    () =>
      Effect.gen(function* () {
        yield* atStoryStart;

        const { story, ports } = resumeStory(true);
        const childLaunch = requestLaunch(
          CHILD,
          undefined,
          undefined,
          Option.some(subagentOf(T1))
        );

        yield* story(
          Story.given(t1, ...launchedT1),
          Story.given(child, ...launchedHistory(childLaunch), runStarted(R1)),
          Story.when(limited(CHILD)),
          committed(
            child,
            limitedRun(),
            new LimitResumeArmed({ runId: R1, at: later("1 hour") })
          ),
          Story.advance("1 hour"),
          committed(child, new LimitResumeDue({ runId: R1 })),
          Story.when(start(CHILD, R2)),
          committed(child, runStarted(R2)),
          Story.when(settle(CHILD, R2, "completed")),
          committed(child, runSettled(R2, "completed", NO_SPEND)),
          committed(t1, autoWakeCounted(1, STORY_START))
        );

        expect({
          resumed: continues(ports).map((call) => call.threadId),
          notes: ports
            .callsOf("Note")
            .map((call) => [
              call.delivery.threadId,
              call.delivery.note._tag === "Settlement"
                ? call.delivery.note.outcome
                : call.delivery.note._tag,
              call.delivery.wake,
            ]),
        }).toStrictEqual({
          resumed: [CHILD],
          notes: [
            [T1, "failed", false],
            [T1, "completed", true],
          ],
        });
      })
  );
});

describe("when a limited run resumes", () => {
  it("waits a minute past a known reset, an hour past the failure without one, and not at all for a reset more than seven days away", () => {
    const failedAt = STORY_START;
    const now = later("5 minutes");

    expect(
      [
        Option.some(later("3 hours")),
        Option.none(),
        Option.some(earlier("1 hour")),
        Option.some(later("8 days")),
      ].map((reset) =>
        Option.map(limitResumeAt({ reset, failedAt, now }), DateTime.formatIso)
      )
    ).toStrictEqual([
      Option.some(DateTime.formatIso(later("181 minutes"))),
      Option.some(DateTime.formatIso(later("1 hour"))),
      Option.some(DateTime.formatIso(later("1 hour"))),
      Option.none(),
    ]);
  });
});
