import { mkdirSync } from "node:fs";
import path from "node:path";

import { ScheduledTaskId } from "@cairn/domain/aggregates/ScheduledTask";
import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  scheduledPromptText,
  scheduledRequestIdOf,
} from "@cairn/domain/policies/FireScheduledTask";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ScheduledTasks } from "@cairn/domain/views/ScheduledTasksView";
import { BRAIN_INPUT_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Duration, Effect, Option, Predicate } from "effect";

import {
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { TEST_SLACK, tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const DUE_AFTER = Duration.seconds(6 * TEST_SLACK);

const TASK = ScheduledTaskId.make("st-e2e-restart");

const PROMPT = "Summarise what changed overnight.";

const ids = {
  projectId: ProjectId.make("p-e2e-scheduled"),
  threadId: ThreadId.make("t-e2e-scheduled"),
};

const launch = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Scheduled"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: ids.threadId,
        projectId: ids.projectId,
        launch: {
          title: Option.none(),
          model: Option.some(FAUX_MODEL),
          workspace: {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          },
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const harnessIdle = (brain: Brain) =>
  eventually(
    "the project thread to go idle in the harness",
    brain.pi.waitForIdle(ids.threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const scheduledInputs = (brain: Brain) =>
  brain.pi.readEntries(ids.threadId).pipe(
    Effect.map((entries) =>
      entries
        .filter((entry) => entry.kind === BRAIN_INPUT_ENTRY_KIND)
        .flatMap((entry) => entry.model ?? [])
        .flatMap((message) => {
          if (message.role !== "user") {
            return [];
          }

          return Predicate.isString(message.content)
            ? [message.content]
            : message.content.flatMap((block) =>
                block.type === "text" ? [block.text] : []
              );
        })
        .filter((text) => text.startsWith("Scheduled task "))
    )
  );

const taskLine = (view: ScheduledTasks | null) =>
  Option.fromUndefinedOr(
    view?.tasks.find((line) => line.taskId === TASK)?.task
  );

const summary = (view: ScheduledTasks | null) =>
  Option.map(taskLine(view), (task) => ({
    nextDueAt: Option.map(task.nextDueAt, DateTime.toEpochMillis),
    lastRun: Option.map(task.lastRun, (run) => ({
      slot: DateTime.toEpochMillis(run.slot),
      status: run.status,
    })),
    runCount: task.runCount,
  }));

const scheduledView = (brain: Brain, token: string) =>
  withApi(brain, token, (api) => api.ScheduledTasksView.get(BRAIN_KEY));

describe("scheduled tasks end to end", () => {
  it.live(
    "sends a scheduled prompt exactly once when the brain restarts between its due time and the send",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-scheduled-");
        const dataDir = path.join(dir, "brain");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const before = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(before, "Schedule laptop");

        yield* withApi(before, device.token, (api) => launch(api, root));
        yield* harnessIdle(before);

        const dueAt = DateTime.addDuration(yield* DateTime.now, DUE_AFTER);

        yield* withApi(before, device.token, (api) =>
          api.CreateScheduledTask({
            taskId: TASK,
            projectId: ids.projectId,
            title: Title.make("Overnight"),
            prompt: PROMPT,
            schedule: { _tag: "Once", at: dueAt },
          })
        );

        const armed = yield* eventually(
          "the task in ScheduledTasksView",
          scheduledView(before, device.token),
          (view) => Option.isSome(taskLine(view))
        );

        yield* before.stop;

        const stoppedAt = yield* DateTime.now;

        yield* Effect.sleep(Duration.sum(DUE_AFTER, Duration.seconds(1)));

        const after = yield* bootBrain({ dataDir });
        const sent = yield* eventually(
          "the occurrence to be recorded after the restart",
          scheduledView(after, device.token),
          (view) =>
            Option.exists(taskLine(view), (task) => Option.isSome(task.lastRun))
        );

        yield* harnessIdle(after);

        const inputsAfterRestart = yield* scheduledInputs(after);

        yield* after.pi.submitTurn({
          threadId: ids.threadId,
          requestId: scheduledRequestIdOf(TASK, dueAt),
          kind: "follow_up",
          inputKind: "brain",
          text: Option.some(scheduledPromptText("Overnight", PROMPT)),
          attachments: [],
        });
        yield* harnessIdle(after);

        const inputsAfterRedelivery = yield* scheduledInputs(after);

        yield* after.stop;

        const again = yield* bootBrain({ dataDir });

        yield* harnessIdle(again);
        yield* Effect.sleep(Duration.seconds(1));

        const inputsAfterSecondRestart = yield* scheduledInputs(again);
        const settled = yield* scheduledView(again, device.token);

        yield* again.stop;

        expect({
          stoppedBeforeDue:
            DateTime.toEpochMillis(stoppedAt) < DateTime.toEpochMillis(dueAt),
          armed: summary(armed),
          sent: summary(sent),
          inputsAfterRestart,
          inputsAfterRedelivery,
          inputsAfterSecondRestart,
          settled: summary(settled),
        }).toStrictEqual({
          stoppedBeforeDue: true,
          armed: Option.some({
            nextDueAt: Option.some(DateTime.toEpochMillis(dueAt)),
            lastRun: Option.none(),
            runCount: 0,
          }),
          sent: Option.some({
            nextDueAt: Option.none(),
            lastRun: Option.some({
              slot: DateTime.toEpochMillis(dueAt),
              status: "sent",
            }),
            runCount: 1,
          }),
          inputsAfterRestart: [`Scheduled task Overnight: ${PROMPT}`],
          inputsAfterRedelivery: [`Scheduled task Overnight: ${PROMPT}`],
          inputsAfterSecondRestart: [`Scheduled task Overnight: ${PROMPT}`],
          settled: Option.some({
            nextDueAt: Option.none(),
            lastRun: Option.some({
              slot: DateTime.toEpochMillis(dueAt),
              status: "sent",
            }),
            runCount: 1,
          }),
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
