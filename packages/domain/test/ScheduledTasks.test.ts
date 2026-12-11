import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Duration, Effect, Layer, Option } from "effect";

import {
  Project,
  ProjectAdded,
  ProjectRemoved,
  ProjectThreadBound,
} from "../src/aggregates/Project.ts";
import {
  CreateScheduledTask,
  DeleteScheduledTask,
  firstSlotAfter,
  FireScheduledTask,
  InvalidSchedule,
  RunScheduledTaskNow,
  ScheduledRunRecorded,
  ScheduledSlotMissed,
  ScheduledTask,
  ScheduledTaskCreated,
  ScheduledTaskDeleted,
  ScheduledTaskDisabled,
  ScheduledTaskDue,
  ScheduledTaskEnabled,
  ScheduledTaskUpdated,
  SetScheduledTaskEnabled,
  slotAfterFiring,
  UpdateScheduledTask,
} from "../src/aggregates/ScheduledTask.ts";
import type {
  ScheduledRunFailure,
  TaskSchedule,
} from "../src/aggregates/ScheduledTask.ts";
import {
  RunStarted,
  Thread,
  ThreadArchived,
} from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import { BRAIN_KEY, ScheduledTaskId } from "../src/Ids.ts";
import { HarnessFailed, PiHarnessPort } from "../src/Ports.ts";
import { ScheduledTasksView } from "../src/views/ScheduledTasksView.ts";
import {
  deviceActor,
  launchedHistory,
  P1,
  P2,
  peerActor,
  R1,
  requestLaunch,
  runSettled,
  runStarted,
  T1,
} from "./Fixtures.ts";
import {
  cairnStory,
  committed,
  makeTestPorts,
  calmPorts,
} from "./TestPorts.ts";

const TASK = ScheduledTaskId.make("st-1");

const task = ScheduledTask.ref(TASK);

const asDevice = Story.provide(CurrentActor, deviceActor);

const MONDAY_MORNING = "2026-01-05T07:00:00.000Z";

const utc = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

const plus = (iso: string, minutes: number): DateTime.Utc =>
  DateTime.addDuration(DateTime.makeUnsafe(iso), Duration.minutes(minutes));

const madrid = DateTime.zoneMakeNamedUnsafe("Europe/Madrid");

const everyMinutes = (minutes: number): TaskSchedule => ({
  _tag: "Interval",
  minutes,
});

const dailyAt = (
  time: string,
  weekdays: ReadonlyArray<number> = [0, 1, 2, 3, 4, 5, 6]
): TaskSchedule => ({
  _tag: "Daily",
  time,
  weekdays,
  timeZone: madrid,
});

const create = (schedule: TaskSchedule, prompt = "Check the inbox") =>
  new CreateScheduledTask({
    taskId: TASK,
    projectId: P1,
    title: "Inbox",
    prompt,
    schedule,
  });

const created = (
  schedule: TaskSchedule,
  nextDueAt: DateTime.Utc,
  prompt = "Check the inbox"
) =>
  new ScheduledTaskCreated({
    projectId: P1,
    title: "Inbox",
    prompt,
    schedule,
    nextDueAt: Option.some(nextDueAt),
  });

const due = (
  slot: DateTime.Utc,
  nextDueAt: Option.Option<DateTime.Utc>,
  lastSentAt: Option.Option<DateTime.Utc> = Option.none(),
  prompt = "Check the inbox"
) =>
  new ScheduledTaskDue({
    slot,
    projectId: P1,
    title: "Inbox",
    prompt,
    manual: false,
    lastSentAt,
    nextDueAt,
  });

const recorded = (
  slot: DateTime.Utc,
  status: "sent" | "skipped" | "failed" = "sent",
  error: Option.Option<ScheduledRunFailure> = Option.none()
) => new ScheduledRunRecorded({ slot, status, error });

const projectWithThread = Story.given(
  Project.ref(P1),
  new ProjectAdded({ title: "Cairn", root: "/srv/cairn", isScratch: false }),
  new ProjectThreadBound({ threadId: T1, replaces: Option.none() })
);

const idleProjectThread = Story.given(
  Thread.ref(T1),
  ...launchedHistory(requestLaunch(T1))
);

const workingProjectThread = Story.given(
  Thread.ref(T1),
  ...launchedHistory(requestLaunch(T1)),
  runStarted(R1)
);

const stoppedProjectThread = Story.given(
  Thread.ref(T1),
  ...launchedHistory(requestLaunch(T1)),
  runStarted(R1),
  runSettled(R1, "stopped")
);

const archivedProjectThread = Story.given(
  Thread.ref(T1),
  ...launchedHistory(requestLaunch(T1)),
  new ThreadArchived({})
);

const ranNow = (
  slot: DateTime.Utc,
  nextDueAt: Option.Option<DateTime.Utc>,
  lastSentAt: Option.Option<DateTime.Utc> = Option.none()
) =>
  new ScheduledTaskDue({
    slot,
    projectId: P1,
    title: "Inbox",
    prompt: "Check the inbox",
    manual: true,
    lastSentAt,
    nextDueAt,
  });

const refusingHarnessStory = () => {
  const ports = makeTestPorts(calmPorts);
  const refusingHarness = Layer.effect(
    PiHarnessPort,
    Effect.gen(function* () {
      const harness = yield* PiHarnessPort;

      return PiHarnessPort.of({
        ...harness,
        submitTurn: (request) =>
          Effect.fail(
            new HarnessFailed({
              threadId: request.threadId,
              operation: "submit",
              failureClass: "provider_error",
              retryable: false,
            })
          ),
      });
    })
  ).pipe(Layer.provide(ports.layer));

  return Story.make(Cairn, {
    layer: CairnHandlers.pipe(
      Layer.provide(refusingHarness),
      Layer.provide(ports.layer)
    ),
  });
};

describe("scheduled task arithmetic", () => {
  it("moves a daily slot with the zone's daylight saving time", () => {
    const schedule = dailyAt("09:00");

    expect([
      firstSlotAfter(schedule, utc("2026-03-28T07:00:00Z")).pipe(
        Option.map(DateTime.formatIso)
      ),
      slotAfterFiring(
        schedule,
        utc("2026-03-28T08:00:00Z"),
        utc("2026-03-28T08:00:01Z")
      ).pipe(Option.map(DateTime.formatIso)),
    ]).toStrictEqual([
      Option.some("2026-03-28T08:00:00.000Z"),
      Option.some("2026-03-29T07:00:00.000Z"),
    ]);
  });

  it("keeps to the chosen weekdays", () => {
    expect(
      firstSlotAfter(dailyAt("18:30", [3]), utc(MONDAY_MORNING)).pipe(
        Option.map(DateTime.formatIso)
      )
    ).toStrictEqual(Option.some("2026-01-07T17:30:00.000Z"));
  });

  it("arms a later daily slot that is still on time after a missed one", () => {
    expect(
      slotAfterFiring(
        dailyAt("09:00"),
        utc("2026-01-05T08:00:00Z"),
        utc("2026-01-06T08:05:00Z")
      ).pipe(Option.map(DateTime.formatIso))
    ).toStrictEqual(Option.some("2026-01-06T08:00:00.000Z"));
  });

  it("skips interval slots a long outage passed instead of firing each", () => {
    expect(
      slotAfterFiring(
        everyMinutes(5),
        utc("2026-01-05T07:05:00Z"),
        utc("2026-01-05T09:02:00Z")
      ).pipe(Option.map(DateTime.formatIso))
    ).toStrictEqual(Option.some("2026-01-05T09:05:00.000Z"));
  });
});

describe(ScheduledTask, () => {
  it.effect("sends an interval task's prompt once each minute", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const first = plus(MONDAY_MORNING, 1);
      const second = plus(MONDAY_MORNING, 2);
      const third = plus(MONDAY_MORNING, 3);

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(1))),
        committed(task, created(everyMinutes(1), first)),
        Story.advance("30 seconds"),
        committed(task),
        Story.advance("30 seconds"),
        committed(task, due(first, Option.some(second)), recorded(first)),
        Story.advance("1 minute"),
        committed(
          task,
          due(second, Option.some(third), Option.some(first)),
          recorded(second)
        ),
        Story.state(task, { runCount: 2 })
      );

      expect(
        ports.callsOf("Submit").map(({ request }) => ({
          threadId: request.threadId,
          requestId: request.requestId,
          inputKind: request.inputKind,
          text: request.text,
        }))
      ).toStrictEqual([
        {
          threadId: T1,
          requestId: `scheduled:st-1:${String(DateTime.toEpochMillis(first))}`,
          inputKind: "scheduled",
          text: Option.some("Scheduled task Inbox: Check the inbox"),
        },
        {
          threadId: T1,
          requestId: `scheduled:st-1:${String(DateTime.toEpochMillis(second))}`,
          inputKind: "scheduled",
          text: Option.some("Scheduled task Inbox: Check the inbox"),
        },
      ]);
    })
  );

  it.effect("keeps the due time when an edit changes only the prompt", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const slot = plus(MONDAY_MORNING, 5);

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(5))),
        committed(task, created(everyMinutes(5), slot)),
        Story.advance("2 minutes"),
        Story.when(
          new UpdateScheduledTask({
            taskId: TASK,
            title: "Inbox",
            prompt: "Check the inbox and the calendar",
            schedule: everyMinutes(5),
          })
        ),
        committed(
          task,
          new ScheduledTaskUpdated({
            title: "Inbox",
            prompt: "Check the inbox and the calendar",
            schedule: everyMinutes(5),
            nextDueAt: Option.some(slot),
          })
        ),
        Story.advance("3 minutes"),
        committed(
          task,
          due(
            slot,
            Option.some(plus(MONDAY_MORNING, 10)),
            Option.none(),
            "Check the inbox and the calendar"
          ),
          recorded(slot)
        )
      );

      expect(
        ports.callsOf("Submit").map(({ request }) => request.text)
      ).toStrictEqual([
        Option.some("Scheduled task Inbox: Check the inbox and the calendar"),
      ]);
    })
  );

  it.effect(
    "moves the due time to the new schedule when an edit changes it",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const oldSlot = plus(MONDAY_MORNING, 5);
        const newSlot = plus(MONDAY_MORNING, 12);

        yield* story(
          projectWithThread,
          idleProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(5))),
          committed(task, created(everyMinutes(5), oldSlot)),
          Story.advance("2 minutes"),
          Story.when(
            new UpdateScheduledTask({
              taskId: TASK,
              title: "Inbox",
              prompt: "Check the inbox",
              schedule: everyMinutes(10),
            })
          ),
          committed(
            task,
            new ScheduledTaskUpdated({
              title: "Inbox",
              prompt: "Check the inbox",
              schedule: everyMinutes(10),
              nextDueAt: Option.some(newSlot),
            })
          ),
          Story.advance("3 minutes"),
          committed(task),
          Story.advance("7 minutes"),
          committed(
            task,
            due(newSlot, Option.some(plus(MONDAY_MORNING, 22))),
            recorded(newSlot)
          )
        );

        expect(
          ports.callsOf("Submit").map(({ request }) => request.requestId)
        ).toStrictEqual([
          `scheduled:st-1:${String(DateTime.toEpochMillis(newSlot))}`,
        ]);
      })
  );

  it.effect("stops firing once disabled, and once deleted", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(1))),
        committed(task, created(everyMinutes(1), plus(MONDAY_MORNING, 1))),
        Story.when(
          new SetScheduledTaskEnabled({ taskId: TASK, enabled: false })
        ),
        committed(task, new ScheduledTaskDisabled({})),
        Story.advance("5 minutes"),
        committed(task),
        Story.state(task, { enabled: false, nextDueAt: Option.none() }),
        Story.when(
          new SetScheduledTaskEnabled({ taskId: TASK, enabled: true })
        ),
        Story.when(new DeleteScheduledTask({ taskId: TASK })),
        committed(
          task,
          new ScheduledTaskEnabled({
            nextDueAt: Option.some(plus(MONDAY_MORNING, 6)),
          }),
          new ScheduledTaskDeleted({})
        ),
        Story.advance("5 minutes"),
        committed(task),
        Story.view(ScheduledTasksView, BRAIN_KEY, { tasks: [] })
      );

      expect(ports.callsOf("Submit")).toStrictEqual([]);
    })
  );

  it.effect(
    "records a daily slot missed by more than ten minutes and arms the next one",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const monday = utc("2026-01-05T08:00:00Z");
        const tuesday = utc("2026-01-06T08:00:00Z");
        const wednesday = utc("2026-01-07T08:00:00Z");

        yield* story(
          projectWithThread,
          idleProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(dailyAt("09:00"))),
          committed(task, created(dailyAt("09:00"), monday)),
          Story.clock("2026-01-05T08:30:00Z"),
          committed(
            task,
            new ScheduledSlotMissed({
              slot: monday,
              nextDueAt: Option.some(tuesday),
            })
          ),
          Story.state(task, (state) => {
            expect(
              state._tag === "Active"
                ? Option.map(state.lastRun, (run) => [
                    DateTime.formatIso(run.slot),
                    run.status,
                  ])
                : Option.none()
            ).toStrictEqual(
              Option.some(["2026-01-05T08:00:00.000Z", "missed"])
            );
          }),
          Story.clock("2026-01-06T08:00:00Z"),
          committed(
            task,
            due(tuesday, Option.some(wednesday)),
            recorded(tuesday)
          )
        );

        expect(ports.callsOf("Submit")).toHaveLength(1);
      })
  );

  it.effect("submits a replayed fire once, under the slot's request id", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const first = plus(MONDAY_MORNING, 1);

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(1))),
        committed(task, created(everyMinutes(1), first)),
        Story.advance("1 minute"),
        committed(
          task,
          due(first, Option.some(plus(MONDAY_MORNING, 2))),
          recorded(first)
        ),
        Story.when(new FireScheduledTask({ taskId: TASK, slot: first })),
        committed(task)
      );

      expect(
        ports.callsOf("Submit").map(({ request }) => request.requestId)
      ).toStrictEqual([
        `scheduled:st-1:${String(DateTime.toEpochMillis(first))}`,
      ]);
    })
  );

  it.effect(
    "skips an occurrence while the last one sent still waits behind a working run",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);
        const second = plus(MONDAY_MORNING, 2);

        yield* story(
          projectWithThread,
          workingProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(1))),
          committed(task, created(everyMinutes(1), first)),
          Story.advance("1 minute"),
          committed(task, due(first, Option.some(second)), recorded(first)),
          Story.advance("1 minute"),
          committed(
            task,
            due(
              second,
              Option.some(plus(MONDAY_MORNING, 3)),
              Option.some(first)
            ),
            recorded(second, "skipped")
          ),
          Story.state(task, { runCount: 1 })
        );

        expect(ports.callsOf("Submit")).toHaveLength(1);
      })
  );

  it.effect(
    "sends one occurrence behind the run its last one started, then skips while that run works",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);
        const second = plus(MONDAY_MORNING, 2);
        const third = plus(MONDAY_MORNING, 3);

        yield* story(
          projectWithThread,
          idleProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(1))),
          committed(task, created(everyMinutes(1), first)),
          Story.advance("1 minute"),
          committed(task, due(first, Option.some(second)), recorded(first)),
          Story.given(
            Thread.ref(T1),
            new RunStarted({
              runId: R1,
              at: DateTime.addDuration(first, Duration.seconds(1)),
            })
          ),
          Story.advance("1 minute"),
          committed(
            task,
            due(second, Option.some(third), Option.some(first)),
            recorded(second)
          ),
          Story.advance("1 minute"),
          committed(
            task,
            due(
              third,
              Option.some(plus(MONDAY_MORNING, 4)),
              Option.some(second)
            ),
            recorded(third, "skipped")
          )
        );

        expect(ports.callsOf("Submit")).toHaveLength(2);
      })
  );

  it.effect(
    "skips an occurrence while the last one sent after a stop is still held",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);
        const second = plus(MONDAY_MORNING, 2);
        const third = plus(MONDAY_MORNING, 3);

        yield* story(
          projectWithThread,
          stoppedProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(1))),
          committed(task, created(everyMinutes(1), first)),
          Story.advance("1 minute"),
          committed(task, due(first, Option.some(second)), recorded(first)),
          Story.advance("1 minute"),
          committed(
            task,
            due(second, Option.some(third), Option.some(first)),
            recorded(second, "skipped")
          ),
          Story.state(task, { runCount: 1 })
        );

        expect(ports.callsOf("Submit")).toHaveLength(1);
      })
  );

  it.effect("records a failure when the project has no project thread", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const first = plus(MONDAY_MORNING, 1);

      yield* story(
        Story.given(
          Project.ref(P2),
          new ProjectAdded({
            title: "Notes",
            root: "/srv/notes",
            isScratch: false,
          })
        ),
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(
          new CreateScheduledTask({
            taskId: TASK,
            projectId: P2,
            title: "Inbox",
            prompt: "Check the inbox",
            schedule: everyMinutes(1),
          })
        ),
        committed(
          task,
          new ScheduledTaskCreated({
            projectId: P2,
            title: "Inbox",
            prompt: "Check the inbox",
            schedule: everyMinutes(1),
            nextDueAt: Option.some(first),
          })
        ),
        Story.advance("1 minute"),
        committed(
          task,
          new ScheduledTaskDue({
            slot: first,
            projectId: P2,
            title: "Inbox",
            prompt: "Check the inbox",
            manual: false,
            lastSentAt: Option.none(),
            nextDueAt: Option.some(plus(MONDAY_MORNING, 2)),
          }),
          recorded(first, "failed", Option.some("no_project_thread"))
        )
      );

      expect(ports.callsOf("Submit")).toStrictEqual([]);
    })
  );

  it.effect(
    "sends a one-off task's slot that Run now preceded on a working thread",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const slot = plus(MONDAY_MORNING, 30);
        const now = plus(MONDAY_MORNING, 10);
        const once: TaskSchedule = { _tag: "Once", at: slot };

        yield* story(
          projectWithThread,
          workingProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(once)),
          committed(task, created(once, slot)),
          Story.advance("10 minutes"),
          Story.when(new RunScheduledTaskNow({ taskId: TASK })),
          committed(task, ranNow(now, Option.some(slot)), recorded(now)),
          Story.advance("20 minutes"),
          committed(
            task,
            due(slot, Option.none(), Option.some(now)),
            recorded(slot)
          ),
          Story.state(task, { runCount: 2 })
        );

        expect(ports.callsOf("Submit")).toHaveLength(2);
      })
  );

  it.effect(
    "runs a task now on a working thread its last occurrence was sent to",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);
        const second = plus(MONDAY_MORNING, 2);
        const now = DateTime.addDuration(first, Duration.seconds(30));

        yield* story(
          projectWithThread,
          workingProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(1))),
          committed(task, created(everyMinutes(1), first)),
          Story.advance("1 minute"),
          committed(task, due(first, Option.some(second)), recorded(first)),
          Story.advance("30 seconds"),
          Story.when(new RunScheduledTaskNow({ taskId: TASK })),
          committed(
            task,
            ranNow(now, Option.some(second), Option.some(first)),
            recorded(now)
          )
        );

        expect(ports.callsOf("Submit")).toHaveLength(2);
      })
  );

  it.effect("records a missed one-off slot and arms nothing after it", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const slot = plus(MONDAY_MORNING, 5);
      const once: TaskSchedule = { _tag: "Once", at: slot };

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(once)),
        committed(task, created(once, slot)),
        Story.clock("2026-01-05T07:30:00Z"),
        committed(
          task,
          new ScheduledSlotMissed({ slot, nextDueAt: Option.none() })
        ),
        Story.state(task, { nextDueAt: Option.none(), runCount: 0 })
      );

      expect(ports.callsOf("Submit")).toStrictEqual([]);
    })
  );

  it.effect(
    "deletes a task whose project never existed when it falls due",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);

        yield* story(
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(everyMinutes(1))),
          committed(task, created(everyMinutes(1), first)),
          Story.advance("1 minute"),
          committed(
            task,
            due(first, Option.some(plus(MONDAY_MORNING, 2))),
            new ScheduledTaskDeleted({})
          ),
          Story.advance("5 minutes"),
          committed(task)
        );

        expect(ports.callsOf("Submit")).toStrictEqual([]);
      })
  );

  it.effect(
    "deletes a task at its next occurrence once its project is removed, and fires it no more",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const first = plus(MONDAY_MORNING, 1);

        yield* story(
          Story.given(
            Project.ref(P1),
            new ProjectAdded({
              title: "Cairn",
              root: "/srv/cairn",
              isScratch: false,
            }),
            new ProjectThreadBound({ threadId: T1, replaces: Option.none() }),
            new ProjectRemoved({})
          ),
          idleProjectThread,
          Story.clock(MONDAY_MORNING),
          asDevice,
          Story.when(create(dailyAt("08:01"))),
          committed(task, created(dailyAt("08:01"), first)),
          Story.advance("1 minute"),
          committed(
            task,
            due(first, Option.some(plus(MONDAY_MORNING, 1 + 24 * 60))),
            new ScheduledTaskDeleted({})
          ),
          Story.state(task, { _tag: "Deleted" }),
          Story.advance("1 day"),
          committed(task)
        );

        expect(ports.callsOf("Submit")).toStrictEqual([]);
      })
  );

  it.effect("records a failure when the project thread is archived", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const first = plus(MONDAY_MORNING, 1);

      yield* story(
        projectWithThread,
        archivedProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(1))),
        committed(task, created(everyMinutes(1), first)),
        Story.advance("1 minute"),
        committed(
          task,
          due(first, Option.some(plus(MONDAY_MORNING, 2))),
          recorded(first, "failed", Option.some("thread_archived"))
        )
      );

      expect(ports.callsOf("Submit")).toStrictEqual([]);
    })
  );

  it.effect("records a failure when the harness refuses the prompt", () =>
    Effect.gen(function* () {
      const first = plus(MONDAY_MORNING, 1);

      yield* refusingHarnessStory()(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(1))),
        committed(task, created(everyMinutes(1), first)),
        Story.advance("1 minute"),
        committed(
          task,
          due(first, Option.some(plus(MONDAY_MORNING, 2))),
          recorded(first, "failed", Option.some("harness_failed"))
        ),
        Story.state(task, { runCount: 0, lastSentAt: Option.none() })
      );
    })
  );

  it.effect("runs a task now without moving its next due time", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const slot = plus(MONDAY_MORNING, 60);
      const now = plus(MONDAY_MORNING, 10);

      yield* story(
        projectWithThread,
        idleProjectThread,
        Story.clock(MONDAY_MORNING),
        asDevice,
        Story.when(create(everyMinutes(60))),
        committed(task, created(everyMinutes(60), slot)),
        Story.advance("10 minutes"),
        Story.when(new RunScheduledTaskNow({ taskId: TASK })),
        committed(
          task,
          new ScheduledTaskDue({
            slot: now,
            projectId: P1,
            title: "Inbox",
            prompt: "Check the inbox",
            manual: true,
            lastSentAt: Option.none(),
            nextDueAt: Option.some(slot),
          }),
          recorded(now)
        ),
        Story.state(task, { nextDueAt: Option.some(slot), runCount: 1 }),
        Story.view(ScheduledTasksView, BRAIN_KEY, (view) => {
          expect(
            view.tasks.map((line) => ({
              taskId: line.taskId,
              projectId: line.task.projectId,
              enabled: line.task.enabled,
              nextDueAt: line.task.nextDueAt,
              lastRun: Option.map(line.task.lastRun, (run) => run.status),
              runCount: line.task.runCount,
            }))
          ).toStrictEqual([
            {
              taskId: TASK,
              projectId: P1,
              enabled: true,
              nextDueAt: Option.some(slot),
              lastRun: Option.some("sent"),
              runCount: 1,
            },
          ]);
        })
      );

      expect(ports.callsOf("Submit")).toHaveLength(1);
    })
  );

  it.effect("refuses a one-off time already past, and a peer brain", () =>
    cairnStory().story(
      Story.clock(MONDAY_MORNING),
      asDevice,
      Story.when(create({ _tag: "Once", at: utc("2026-01-05T06:00:00Z") })),
      Story.rejected(
        new InvalidSchedule({ taskId: TASK, reason: "once_in_past" })
      ),
      Story.provide(CurrentActor, peerActor),
      Story.when(create(everyMinutes(1))),
      Story.rejected(new Forbidden({ reason: "peer_scope" })),
      Story.view(ScheduledTasksView, BRAIN_KEY, Story.none)
    )
  );
});
