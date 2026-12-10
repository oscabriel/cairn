import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import {
  ActiveScheduledTask,
  ScheduledTask,
  ScheduledTaskId,
} from "../aggregates/ScheduledTask.ts";
import type { ScheduledTaskState } from "../aggregates/ScheduledTask.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { BRAIN_KEY, BrainSingletonKey } from "../Ids.ts";
import { readBrainWide } from "./ReadAccess.ts";

export const ScheduledTaskLine = Schema.Struct({
  taskId: ScheduledTaskId,
  task: ActiveScheduledTask,
});

export type ScheduledTaskLine = typeof ScheduledTaskLine.Type;

export const ScheduledTasks = Schema.Struct({
  tasks: Schema.Array(ScheduledTaskLine),
});

export type ScheduledTasks = typeof ScheduledTasks.Type;

const evolveTask = ScheduledTask.definition.evolve;

type TaskEnvelope = Domain.Aggregate.Envelope<ScheduledTaskId>;

const withTask = (
  view: ScheduledTasks,
  taskId: ScheduledTaskId,
  apply: (task: ScheduledTaskState) => ScheduledTaskState
): ScheduledTasks => {
  const current: ScheduledTaskState =
    view.tasks.find((line) => line.taskId === taskId)?.task ??
    ({ _tag: "Absent" } as const);
  const next = apply(current);
  const others = view.tasks.filter((line) => line.taskId !== taskId);

  if (next._tag !== "Active") {
    return { tasks: others };
  }

  return view.tasks.some((line) => line.taskId === taskId)
    ? {
        tasks: view.tasks.map((line) =>
          line.taskId === taskId ? { taskId, task: next } : line
        ),
      }
    : { tasks: [...others, { taskId, task: next }] };
};

const at = (
  envelope: Domain.Aggregate.Envelope,
  id: ScheduledTaskId
): TaskEnvelope => ({ ...envelope, id });

export class ScheduledTasksView extends Domain.View(
  "ScheduledTasksView",
  {
    from: [ScheduledTask],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: ScheduledTasks,
    initial: { tasks: [] },
    keyOf: { ScheduledTask: () => BRAIN_KEY },
    evolve: {
      ScheduledTaskCreated: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskCreated(task, event, at(envelope, source.id))
        ),
      ScheduledTaskUpdated: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskUpdated(task, event, at(envelope, source.id))
        ),
      ScheduledTaskEnabled: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskEnabled(task, event, at(envelope, source.id))
        ),
      ScheduledTaskDisabled: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskDisabled(task, event, at(envelope, source.id))
        ),
      ScheduledTaskDeleted: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskDeleted(task, event, at(envelope, source.id))
        ),
      ScheduledTaskDue: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledTaskDue(task, event, at(envelope, source.id))
        ),
      ScheduledSlotMissed: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledSlotMissed(task, event, at(envelope, source.id))
        ),
      ScheduledRunRecorded: (view, event, { envelope, source }) =>
        withTask(view, source.id, (task) =>
          evolveTask.ScheduledRunRecorded(task, event, at(envelope, source.id))
        ),
    },
  },
  {
    description:
      "This brain's scheduled tasks, oldest first: each one's project, title, prompt, schedule, whether it is on, when it is next due, how its last occurrence went and how many it has sent. A deleted task leaves the list.",
  }
) {}

export const ScheduledTasksViewLive = ScheduledTasksView.toLayer(
  Effect.succeed(() => readBrainWide())
);
