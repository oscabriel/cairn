import { isScratchProject, Project } from "@cairn/domain/aggregates/Project";
import {
  CreateScheduledTask,
  DeleteScheduledTask,
  RunScheduledTaskNow,
  ScheduledTask,
  ScheduledTaskNotFound,
  scheduledTaskOf,
  SetScheduledTaskEnabled,
  UpdateScheduledTask,
} from "@cairn/domain/aggregates/ScheduledTask";
import { Thread, ThreadNotFound } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ProjectId, ScheduledTaskId, ThreadId } from "@cairn/domain/Ids";
import { ScheduledTasksView } from "@cairn/domain/views/ScheduledTasksView";
import type { ScheduledTaskLine } from "@cairn/domain/views/ScheduledTasksView";
import {
  NoProjectThreadToSchedule,
  NotThisProjectsTask,
  ScheduleOperations,
  SchedulesUnavailable,
} from "@cairn/harness/tools/ScheduleTools";
import type {
  CreateScheduledTaskRequest,
  ScheduledTaskRemoval,
  ScheduledTaskTarget,
  ScheduleOperation,
  UpdateScheduledTaskRequest,
} from "@cairn/harness/tools/ScheduleTools";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const SCHEDULE_TOOLS_ACTOR = "schedule-tools";

const unavailable =
  (operation: ScheduleOperation, retryable: boolean) => (cause: unknown) =>
    Effect.logWarning(
      "a scheduled task operation could not finish",
      cause
    ).pipe(
      Effect.annotateLogs({ operation }),
      Effect.andThen(
        Effect.fail(new SchedulesUnavailable({ operation, retryable, cause }))
      )
    );

interface TaskLineIds {
  readonly scheduledTaskId: ScheduledTaskId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}

const lifecycle = (
  message: string,
  event: string,
  ids: TaskLineIds,
  decision: string
) =>
  Effect.logInfo(message).pipe(
    Effect.annotateLogs({ event, ...ids, decision })
  );

const refused = (
  operation: ScheduleOperation,
  ids: TaskLineIds,
  decision: "other_project" | "no_project_thread"
) =>
  lifecycle(
    "scheduled task operation refused to a thread",
    "scheduled_task.refused",
    ids,
    decision
  ).pipe(Effect.annotateLogs({ operation }));

const updateDecision = (edits: boolean, enabled: Option.Option<boolean>) => {
  const switched = Option.map(enabled, (on) => (on ? "resumed" : "paused"));

  if (!edits) {
    return Option.getOrElse(switched, () => "unchanged");
  }

  return Option.match(switched, {
    onNone: () => "edited",
    onSome: (word) => `edited_and_${word}`,
  });
};

const guarded =
  (operation: ScheduleOperation) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.catchDefect(unavailable(operation, false)));

export const ScheduleOperationsLive = Layer.effect(
  ScheduleOperations,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const callerProject = Effect.fn("ScheduleOperations.callerProject")(
      function* (callerThreadId: ThreadId) {
        const state = yield* access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            return yield* threads.get(callerThreadId);
          })
        );

        if (state._tag !== "Thread") {
          return yield* new ThreadNotFound({ threadId: callerThreadId });
        }

        return state.projectId;
      }
    );

    const taskState = (taskId: ScheduledTaskId) =>
      access.run(
        Effect.gen(function* () {
          const tasks = yield* ScheduledTask;

          return yield* tasks.get(taskId);
        })
      );

    const lineOf = Effect.fn("ScheduleOperations.lineOf")(function* (
      taskId: ScheduledTaskId
    ) {
      const active = scheduledTaskOf(yield* taskState(taskId), taskId);

      if (active._tag !== "Active") {
        return yield* active;
      }

      return { taskId, task: active } satisfies ScheduledTaskLine;
    });

    const ownedTask = Effect.fn("ScheduleOperations.ownedTask")(function* (
      target: Pick<ScheduledTaskTarget, "callerThreadId" | "taskId">,
      operation: ScheduleOperation
    ) {
      const projectId = yield* callerProject(target.callerThreadId);
      const line = yield* lineOf(target.taskId);

      if (line.task.projectId !== projectId) {
        yield* refused(
          operation,
          {
            scheduledTaskId: target.taskId,
            threadId: target.callerThreadId,
            projectId,
          },
          "other_project"
        );

        return yield* new NotThisProjectsTask({
          taskId: target.taskId,
          callerThreadId: target.callerThreadId,
        });
      }

      return line;
    });

    const projectThreadOf = Effect.fn("ScheduleOperations.projectThreadOf")(
      function* (request: CreateScheduledTaskRequest, projectId: ProjectId) {
        const project = yield* access.run(
          Effect.gen(function* () {
            const projects = yield* Project;

            return yield* projects.get(projectId);
          })
        );

        if (
          project._tag !== "Active" ||
          Option.isNone(project.projectThreadId)
        ) {
          yield* refused(
            "create",
            {
              scheduledTaskId: request.taskId,
              threadId: request.callerThreadId,
              projectId,
            },
            "no_project_thread"
          );

          return yield* new NoProjectThreadToSchedule({
            projectId,
            scratch: isScratchProject(project),
          });
        }

        return project.projectThreadId.value;
      }
    );

    const create = Effect.fn("ScheduleOperations.create")(
      function* (request: CreateScheduledTaskRequest) {
        const projectId = yield* callerProject(request.callerThreadId);

        yield* projectThreadOf(request, projectId);

        yield* access.run(
          Effect.gen(function* () {
            const tasks = yield* ScheduledTask;

            yield* tasks
              .send(
                new CreateScheduledTask({
                  taskId: request.taskId,
                  projectId,
                  title: request.title,
                  prompt: request.prompt,
                  schedule: request.schedule,
                }),
                { commandId: request.commandId }
              )
              .pipe(asSystem(SCHEDULE_TOOLS_ACTOR));
          })
        );

        yield* lifecycle(
          "scheduled task created by a thread",
          "scheduled_task.created",
          {
            scheduledTaskId: request.taskId,
            threadId: request.callerThreadId,
            projectId,
          },
          "created"
        );

        return yield* lineOf(request.taskId);
      },
      Effect.catchTags({
        Forbidden: unavailable("create", false),
        CommandIdReused: unavailable("create", false),
        ScheduledTaskNotFound: unavailable("create", true),
        ScheduledTaskDeletedError: unavailable("create", false),
      }),
      guarded("create")
    );

    const list = Effect.fn("ScheduleOperations.list")(
      function* (callerThreadId: ThreadId) {
        const projectId = yield* callerProject(callerThreadId);
        const view = yield* access.run(
          Effect.gen(function* () {
            const views = yield* ScheduledTasksView;

            return yield* views.get(BRAIN_KEY);
          })
        );

        return Option.match(view, {
          onNone: (): ReadonlyArray<ScheduledTaskLine> => [],
          onSome: (found) =>
            found.tasks.filter((line) => line.task.projectId === projectId),
        });
      },
      Effect.catchTags({
        ConsistencyTimeout: unavailable("list", true),
      }),
      guarded("list")
    );

    const update = Effect.fn("ScheduleOperations.update")(
      function* (request: UpdateScheduledTaskRequest) {
        const current = yield* ownedTask(request, "update");
        const edits =
          Option.isSome(request.title) ||
          Option.isSome(request.prompt) ||
          Option.isSome(request.schedule);

        yield* access.run(
          Effect.gen(function* () {
            const tasks = yield* ScheduledTask;

            if (edits) {
              yield* tasks
                .send(
                  new UpdateScheduledTask({
                    taskId: request.taskId,
                    title: Option.getOrElse(
                      request.title,
                      () => current.task.title
                    ),
                    prompt: Option.getOrElse(
                      request.prompt,
                      () => current.task.prompt
                    ),
                    schedule: Option.getOrElse(
                      request.schedule,
                      () => current.task.schedule
                    ),
                  }),
                  { commandId: `${request.commandId}:edit` }
                )
                .pipe(asSystem(SCHEDULE_TOOLS_ACTOR));
            }

            if (Option.isSome(request.enabled)) {
              yield* tasks
                .send(
                  new SetScheduledTaskEnabled({
                    taskId: request.taskId,
                    enabled: request.enabled.value,
                  }),
                  { commandId: `${request.commandId}:enabled` }
                )
                .pipe(asSystem(SCHEDULE_TOOLS_ACTOR));
            }
          })
        );

        yield* lifecycle(
          "scheduled task changed by a thread",
          "scheduled_task.updated",
          {
            scheduledTaskId: request.taskId,
            threadId: request.callerThreadId,
            projectId: current.task.projectId,
          },
          updateDecision(edits, request.enabled)
        );

        return yield* lineOf(request.taskId);
      },
      Effect.catchTags({
        Forbidden: unavailable("update", false),
        CommandIdReused: unavailable("update", false),
      }),
      guarded("update")
    );

    const remove = Effect.fn("ScheduleOperations.remove")(
      function* (target: ScheduledTaskTarget) {
        const projectId = yield* callerProject(target.callerThreadId);
        const state = yield* taskState(target.taskId);

        if (state._tag === "Absent") {
          return yield* new ScheduledTaskNotFound({ taskId: target.taskId });
        }

        if (state.projectId !== projectId) {
          yield* refused(
            "delete",
            {
              scheduledTaskId: target.taskId,
              threadId: target.callerThreadId,
              projectId,
            },
            "other_project"
          );

          return yield* new NotThisProjectsTask({
            taskId: target.taskId,
            callerThreadId: target.callerThreadId,
          });
        }

        if (state._tag === "Deleted") {
          return {
            taskId: target.taskId,
            title: state.title,
            alreadyDeleted: true,
          } satisfies ScheduledTaskRemoval;
        }

        yield* access.run(
          Effect.gen(function* () {
            const tasks = yield* ScheduledTask;

            yield* tasks
              .send(new DeleteScheduledTask({ taskId: target.taskId }), {
                commandId: target.commandId,
              })
              .pipe(asSystem(SCHEDULE_TOOLS_ACTOR));
          })
        );

        yield* lifecycle(
          "scheduled task deleted by a thread",
          "scheduled_task.deleted",
          {
            scheduledTaskId: target.taskId,
            threadId: target.callerThreadId,
            projectId,
          },
          "deleted"
        );

        return {
          taskId: target.taskId,
          title: state.title,
          alreadyDeleted: false,
        } satisfies ScheduledTaskRemoval;
      },
      Effect.catchTags({
        Forbidden: unavailable("delete", false),
        CommandIdReused: unavailable("delete", false),
      }),
      guarded("delete")
    );

    const runNow = Effect.fn("ScheduleOperations.runNow")(
      function* (target: ScheduledTaskTarget) {
        const owned = yield* ownedTask(target, "run_now");

        yield* access.run(
          Effect.gen(function* () {
            const tasks = yield* ScheduledTask;

            yield* tasks
              .send(new RunScheduledTaskNow({ taskId: target.taskId }), {
                commandId: target.commandId,
              })
              .pipe(asSystem(SCHEDULE_TOOLS_ACTOR));
          })
        );

        yield* lifecycle(
          "scheduled task run now by a thread",
          "scheduled_task.run_now",
          {
            scheduledTaskId: target.taskId,
            threadId: target.callerThreadId,
            projectId: owned.task.projectId,
          },
          "requested"
        );

        return yield* lineOf(target.taskId);
      },
      Effect.catchTags({
        Forbidden: unavailable("run_now", false),
        CommandIdReused: unavailable("run_now", false),
      }),
      guarded("run_now")
    );

    return ScheduleOperations.of({ create, list, update, remove, runNow });
  })
);
