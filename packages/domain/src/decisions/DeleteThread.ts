import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  activeProject,
  clearsProjectThread,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadConflict,
} from "../aggregates/Project.ts";
import {
  deleteEvents,
  presentThread,
  StopRequested,
  Thread,
  ThreadDeleted,
  ThreadNotFound,
  WakeHeld,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide, commandThreadFrom } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";

export const CannotDeleteReason = Schema.Literals(["workflow_node"]);

export type CannotDeleteReason = typeof CannotDeleteReason.Type;

export class CannotDeleteThread extends Domain.Rejection(
  "CannotDeleteThread",
  { threadId: ThreadId, reason: CannotDeleteReason },
  { httpApiStatus: 409 }
) {}

export class DeleteThread extends Domain.Command(
  "DeleteThread",
  {
    middleware: [AuthMiddleware],
    input: { projectId: ProjectId, threadId: ThreadId },
    events: [StopRequested, WakeHeld, ThreadDeleted],
    rejects: [
      ProjectNotFound,
      ProjectRemovedError,
      ProjectThreadConflict,
      ThreadNotFound,
      CannotDeleteThread,
      Forbidden,
    ],
  },
  {
    description:
      "Delete a thread for good: stop its run and its subagents, then take it out of every list. Its subagent threads are deleted after it and its own folder is removed. Refused for the project's current project thread and for a workflow node, which its workflow stops instead.",
  }
) {}

interface DeleteThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class DeleteThreadDecision extends Domain.Decision(DeleteThread, {
  reads: { project: Project, thread: Thread },
  keyOf: (command) => ({
    project: command.projectId,
    thread: command.threadId,
  }),
  decide: Effect.fn("DeleteThread.decide")(function* (
    { project, thread }: DeleteThreadReads,
    command: DeleteThread
  ) {
    const active = activeProject(project.state, command.projectId);

    if (active._tag !== "Active") {
      yield* commandBrainWide();

      return yield* active;
    }

    const present = presentThread(thread.state, command.threadId);

    if (present._tag !== "Thread") {
      yield* commandBrainWide();

      return yield* present;
    }

    yield* commandThreadFrom(present.origin);

    if (present.projectId !== command.projectId) {
      return yield* new ProjectThreadConflict({
        reason: "wrong_project",
        current: active.projectThreadId,
      });
    }

    if (clearsProjectThread(active, command.threadId)) {
      return yield* new ProjectThreadConflict({
        reason: "current_project_thread",
        current: active.projectThreadId,
      });
    }

    if (
      Option.exists(
        present.lineage,
        (lineage) => lineage.relation === "workflow_node"
      )
    ) {
      return yield* new CannotDeleteThread({
        threadId: command.threadId,
        reason: "workflow_node",
      });
    }

    return deleteEvents(present).map((event) => thread.record(event));
  }),
}) {}
