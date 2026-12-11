import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option } from "effect";

import { Project } from "../aggregates/Project.ts";
import type { ActiveProject } from "../aggregates/Project.ts";
import {
  FireScheduledTask,
  fireCommandIdOf,
  RecordScheduledRun,
  RetireScheduledTask,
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
} from "../aggregates/ScheduledTask.ts";
import { Thread } from "../aggregates/Thread.ts";
import type { RunState, ThreadRecord } from "../aggregates/Thread.ts";
import type { ScheduledTaskId, ThreadId } from "../Ids.ts";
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

    return Effect.fn("ArmScheduledTask.handle")(function* ({ source, event }) {
      if (event._tag === "ScheduledSlotMissed") {
        yield* Effect.logInfo("scheduled task slot missed").pipe(
          Effect.annotateLogs({
            event: "scheduled_task.missed",
            scheduledTaskId: source.id,
            slot: DateTime.formatIso(event.slot),
          })
        );
      }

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
      "Send a due scheduled task's prompt into its project's project thread as a scheduled input, which a stop keeps and which queues behind a held queue instead of releasing it, under a request id made from the task and its slot, so a redelivery sends it once, then record the occurrence as sent, failed (the project has no project thread, it is archived, or the harness refused it) or skipped (a later slot follows and the last occurrence sent still waits, behind the run that was working when it was sent or in the held queue of a run that stopped or failed before it was sent). A task whose project is gone is deleted instead, so it fires no more.",
  }
) {}

interface Outcome {
  readonly status: RecordedRunStatus;
  readonly error: Option.Option<ScheduledRunFailure>;
  readonly threadId: Option.Option<ThreadId>;
}

const failed = (
  error: ScheduledRunFailure,
  threadId: Option.Option<ThreadId>
): Outcome => ({ status: "failed", error: Option.some(error), threadId });

const sentTo = (threadId: ThreadId): Outcome => ({
  status: "sent",
  error: Option.none(),
  threadId: Option.some(threadId),
});

const skippedOn = (threadId: ThreadId): Outcome => ({
  status: "skipped",
  error: Option.none(),
  threadId: Option.some(threadId),
});

const mayBeSkipped = (event: ScheduledTaskDue): boolean =>
  !event.manual && Option.isSome(event.nextDueAt);

export const scheduledRequestIdOf = (
  taskId: ScheduledTaskId,
  slot: DateTime.Utc
): RequestId =>
  RequestId.make(`scheduled:${taskId}:${String(DateTime.toEpochMillis(slot))}`);

export const scheduledPromptText = (title: string, prompt: string): string =>
  `Scheduled task ${title}: ${prompt}`;

const atOrAfter = (later: DateTime.Utc, earlier: DateTime.Utc): boolean =>
  DateTime.toEpochMillis(later) >= DateTime.toEpochMillis(earlier);

const heldSinceRunSettled = (run: RunState, sentAt: DateTime.Utc): boolean =>
  (run.activity === "stopped" || run.activity === "failed") &&
  Option.exists(run.endedAt, (endedAt) => atOrAfter(sentAt, endedAt));

export const lastSentStillWaiting = (
  lastSentAt: Option.Option<DateTime.Utc>,
  thread: ThreadRecord
): boolean =>
  Option.exists(lastSentAt, (sentAt) =>
    thread.run.activity === "working"
      ? !Option.exists(thread.run.startedAt, (startedAt) =>
          atOrAfter(startedAt, sentAt)
        )
      : heldSinceRunSettled(thread.run, sentAt)
  );

export const SendScheduledPromptLive = SendScheduledPrompt.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const tasks = yield* ScheduledTask;
    const projects = yield* Project;
    const threads = yield* Thread;

    const outcomeOf = Effect.fn("SendScheduledPrompt.outcomeOf")(function* (
      taskId: ScheduledTaskId,
      event: ScheduledTaskDue,
      project: ActiveProject
    ) {
      if (Option.isNone(project.projectThreadId)) {
        return failed("no_project_thread", Option.none());
      }

      const threadId = project.projectThreadId.value;
      const thread = yield* threads.get(Thread.ref(threadId));

      if (thread._tag !== "Thread" || thread.archived) {
        return failed("thread_archived", Option.some(threadId));
      }

      if (
        mayBeSkipped(event) &&
        lastSentStillWaiting(event.lastSentAt, thread)
      ) {
        return skippedOn(threadId);
      }

      return yield* harness
        .submitTurn({
          threadId,
          requestId: scheduledRequestIdOf(taskId, event.slot),
          kind: "follow_up",
          inputKind: "scheduled",
          text: Option.some(scheduledPromptText(event.title, event.prompt)),
          attachments: [],
        })
        .pipe(
          Effect.retry({
            schedule: policyRetry,
            while: (error) => error.retryable,
          }),
          Effect.as(sentTo(threadId)),
          Effect.catchTag("HarnessFailed", () =>
            Effect.succeed(failed("harness_failed", Option.some(threadId)))
          )
        );
    });

    return Effect.fn("SendScheduledPrompt.handle")(function* ({
      source,
      event,
    }) {
      const project = yield* projects.get(Project.ref(event.projectId));

      if (project._tag !== "Active") {
        yield* tasks.send(new RetireScheduledTask({ taskId: source.id }));
        yield* Effect.logInfo("scheduled task retired").pipe(
          Effect.annotateLogs({
            event: "scheduled_task.retired",
            scheduledTaskId: source.id,
            projectId: event.projectId,
            slot: DateTime.formatIso(event.slot),
            reason: "project_missing",
          })
        );
        return;
      }

      const outcome = yield* outcomeOf(source.id, event, project);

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
          scheduledTaskId: source.id,
          projectId: event.projectId,
          threadId: Option.getOrElse(outcome.threadId, () => "none"),
          slot: DateTime.formatIso(event.slot),
          status: outcome.status,
          reason: Option.getOrElse(outcome.error, () => "none"),
        })
      );
    });
  }),
  { retry: policyRetry }
);
