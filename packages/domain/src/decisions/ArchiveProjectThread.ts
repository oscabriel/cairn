import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import {
  activeProject,
  clearsProjectThread,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadCleared,
  ProjectThreadConflict,
} from "../aggregates/Project.ts";
import {
  archiveEvents,
  existingThread,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadNotFound,
  WakeHeld,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide, commandThreadFrom } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";

export class ArchiveProjectThread extends Domain.Command(
  "ArchiveProjectThread",
  {
    middleware: [AuthMiddleware],
    input: { projectId: ProjectId, threadId: ThreadId },
    events: [StopRequested, WakeHeld, ThreadArchived, ProjectThreadCleared],
    rejects: [
      ProjectNotFound,
      ProjectRemovedError,
      ProjectThreadConflict,
      ThreadNotFound,
      Forbidden,
    ],
  },
  {
    description:
      "Archive a thread in a project and clear the project's mark in the same commit when that thread is the project thread, so a project never points at an archived thread.",
  }
) {}

interface ArchiveProjectThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class ArchiveProjectThreadDecision extends Domain.Decision(
  ArchiveProjectThread,
  {
    reads: { project: Project, thread: Thread },
    keyOf: (command) => ({
      project: command.projectId,
      thread: command.threadId,
    }),
    decide: Effect.fn("ArchiveProjectThread.decide")(function* (
      { project, thread }: ArchiveProjectThreadReads,
      command: ArchiveProjectThread
    ) {
      const active = activeProject(project.state, command.projectId);

      if (active._tag !== "Active") {
        yield* commandBrainWide();

        return yield* active;
      }

      const present = existingThread(thread.state, command.threadId);

      if (present._tag !== "Thread") {
        yield* commandBrainWide();

        return yield* present;
      }

      if (present.projectId !== command.projectId) {
        yield* commandThreadFrom(present.origin);

        return yield* new ProjectThreadConflict({
          reason: "wrong_project",
          current: active.projectThreadId,
        });
      }

      if (clearsProjectThread(active, command.threadId)) {
        yield* commandBrainWide();

        return [
          ...archiveEvents(present).map((event) => thread.record(event)),
          project.record(
            new ProjectThreadCleared({ threadId: command.threadId })
          ),
        ];
      }

      yield* commandThreadFrom(present.origin);

      return archiveEvents(present).map((event) => thread.record(event));
    }),
  }
) {}
