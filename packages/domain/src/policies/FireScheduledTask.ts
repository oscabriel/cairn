import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option } from "effect";

import { Project } from "../aggregates/Project.ts";
import {
  FireScheduledTask,
  fireCommandIdOf,
  RecordScheduledRun,
  ScheduledSlotMissed,
  ScheduledTask,
  ScheduledTaskCreated,
  ScheduledTaskDeleted,
  ScheduledTaskDisabled,
  ScheduledTaskDue,
  ScheduledTaskEnabled,
  ScheduledTaskUpdated,
} from "../aggregates/ScheduledTask.ts";
import type {
  RecordedRunStatus,
  ScheduledRunFailure,
  ScheduledTaskId,
} from "../aggregates/ScheduledTask.ts";
import { Thread } from "../aggregates/Thread.ts";
import type { ThreadRecord } from "../aggregates/Thread.ts";
import { PiHarnessPort, RequestId } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ArmScheduledTask extends Domain.Policy(
  "ArmScheduledTask",
  {
    from: ScheduledTask,
    on: [
      ScheduledTaskCreated,
      ScheduledTaskUpdated,
      ScheduledTaskEnabled,
      ScheduledTaskDisabled,
      ScheduledTaskDeleted,
      ScheduledTaskDue,
      ScheduledSlotMissed,
    ],
  },
  {
    description:
      "Keep one durable fire armed per scheduled task, at the slot its state says is next due: armed again under the same command id whenever the task changes or fires, so an edit that keeps the slot leaves the due run where it was, and taken away once the task is off or deleted.",
  }
) {}

export const ArmScheduledTaskLive = ArmScheduledTask.toLayer(
  Effect.gen(function* () {
    const tasks = yield* ScheduledTask;

    return Effect.fn("ArmScheduledTask.handle")(function* ({ source }) {
      const task = yield* tasks.get(source);
      const commandId = fireCommandIdOf(source.id);

      if (
        task._tag === "Active" &&
        task.enabled &&
        Option.isSome(task.nextDueAt)
      ) {
        const slot = task.nextDueAt.value;
        const now = yield* DateTime.now;

        yield* tasks.schedule(
          new FireScheduledTask({ taskId: source.id, slot }),
          { at: DateTime.max(slot, now), commandId }
        );
        return;
      }

      yield* tasks
        .unschedule(source, commandId)
        .pipe(
          Effect.catchTag(
            ["AlreadyExecuted", "AlreadyCancelled", "NotScheduled"],
            skipBecause("scheduled task fire already gone")
          )
        );
    });
  })
);

export class SendScheduledPrompt extends Domain.Policy(
  "SendScheduledPrompt",
  { from: ScheduledTask, on: [ScheduledTaskDue] },
  {
    description:
      "Send a due scheduled task's prompt into its project's project thread as a brain input under a request id made from the task and its slot, so a redelivery sends it once, then record the occurrence as sent, failed (the project or its project thread is gone or archived, or the harness refused it) or skipped (the last occurrence sent still waits behind the run that was working when it was sent).",
  }
) {}

interface Outcome {
  readonly status: RecordedRunStatus;
  readonly error: Option.Option<ScheduledRunFailure>;
}

const failed = (error: ScheduledRunFailure): Outcome => ({
  status: "failed",
  error: Option.some(error),
});

const SENT: Outcome = { status: "sent", error: Option.none() };

const SKIPPED: Outcome = { status: "skipped", error: Option.none() };

export const scheduledRequestIdOf = (
  taskId: ScheduledTaskId,
  slot: DateTime.Utc
): RequestId =>
  RequestId.make(`scheduled:${taskId}:${String(DateTime.toEpochMillis(slot))}`);

export const scheduledPromptText = (title: string, prompt: string): string =>
  `Scheduled task ${title}: ${prompt}`;

export const lastSentStillWaiting = (
  lastSentAt: Option.Option<DateTime.Utc>,
  thread: ThreadRecord
): boolean =>
  thread.run.activity === "working" &&
  Option.exists(
    lastSentAt,
    (sentAt) =>
      !Option.exists(
        thread.run.startedAt,
        (startedAt) =>
          DateTime.toEpochMillis(startedAt) >= DateTime.toEpochMillis(sentAt)
      )
  );

export const SendScheduledPromptLive = SendScheduledPrompt.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const tasks = yield* ScheduledTask;
    const projects = yield* Project;
    const threads = yield* Thread;

    const outcomeOf = Effect.fn("SendScheduledPrompt.outcomeOf")(function* (
      taskId: ScheduledTaskId,
      event: ScheduledTaskDue
    ) {
      const project = yield* projects.get(Project.ref(event.projectId));

      if (project._tag !== "Active") {
        return failed("project_missing");
      }

      if (Option.isNone(project.projectThreadId)) {
        return failed("no_project_thread");
      }

      const threadId = project.projectThreadId.value;
      const thread = yield* threads.get(Thread.ref(threadId));

      if (thread._tag !== "Thread" || thread.archived) {
        return failed("thread_archived");
      }

      if (!event.manual && lastSentStillWaiting(event.lastSentAt, thread)) {
        return SKIPPED;
      }

      return yield* harness
        .submitTurn({
          threadId,
          requestId: scheduledRequestIdOf(taskId, event.slot),
          kind: "follow_up",
          inputKind: "brain",
          text: Option.some(scheduledPromptText(event.title, event.prompt)),
          attachments: [],
        })
        .pipe(
          Effect.retry({
            schedule: policyRetry,
            while: (error) => error.retryable,
          }),
          Effect.as(SENT),
          Effect.catchTag("HarnessFailed", () =>
            Effect.succeed(failed("harness_failed"))
          )
        );
    });

    return Effect.fn("SendScheduledPrompt.handle")(function* ({
      source,
      event,
    }) {
      const outcome = yield* outcomeOf(source.id, event);

      yield* tasks.send(
        new RecordScheduledRun({
          taskId: source.id,
          slot: event.slot,
          status: outcome.status,
          error: outcome.error,
        })
      );
      yield* Effect.logInfo("scheduled task occurrence recorded").pipe(
        Effect.annotateLogs({
          event: "scheduled_task.occurrence",
          taskId: source.id,
          projectId: event.projectId,
          status: outcome.status,
          reason: Option.getOrElse(outcome.error, () => "none"),
        })
      );
    });
  }),
  { retry: policyRetry }
);
