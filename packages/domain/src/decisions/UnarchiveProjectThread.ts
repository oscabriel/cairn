import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import type { ActiveProject } from "../aggregates/Project.ts";
import {
  activeProject,
  clearsProjectThread,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadBound,
  ProjectThreadConflict,
} from "../aggregates/Project.ts";
import type { ThreadRecord } from "../aggregates/Thread.ts";
import {
  existingThread,
  Thread,
  ThreadNotFound,
  ThreadUnarchived,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";

export class UnarchiveProjectThread extends Domain.Command(
  "UnarchiveProjectThread",
  {
    middleware: [AuthMiddleware],
    input: { projectId: ProjectId, threadId: ThreadId },
    events: [ThreadUnarchived, ProjectThreadBound],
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
      "Unarchive a folder project's top-level thread and mark it as the project thread again, in one commit, or unarchive a subagent of the project's current project thread, which leaves the mark alone. Refused while another thread is the project thread, and for any other thread with a parent.",
  }
) {}

const isSubagentOfProjectThread = (
  project: ActiveProject,
  thread: ThreadRecord
): boolean =>
  Option.exists(
    thread.lineage,
    (lineage) =>
      lineage.relation === "subagent" &&
      clearsProjectThread(project, lineage.rootThreadId)
  );

interface UnarchiveProjectThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class UnarchiveProjectThreadDecision extends Domain.Decision(
  UnarchiveProjectThread,
  {
    reads: { project: Project, thread: Thread },
    keyOf: (command) => ({
      project: command.projectId,
      thread: command.threadId,
    }),
    decide: Effect.fn("UnarchiveProjectThread.decide")(function* (
      { project, thread }: UnarchiveProjectThreadReads,
      command: UnarchiveProjectThread
    ) {
      yield* commandBrainWide();

      const active = activeProject(project.state, command.projectId);

      if (active._tag !== "Active") {
        return yield* active;
      }

      const present = existingThread(thread.state, command.threadId);

      if (present._tag !== "Thread") {
        return yield* present;
      }

      if (
        !active.isScratch &&
        present.projectId === command.projectId &&
        isSubagentOfProjectThread(active, present)
      ) {
        return present.archived
          ? [thread.record(new ThreadUnarchived({}))]
          : [];
      }

      if (
        active.isScratch ||
        present.projectId !== command.projectId ||
        Option.isSome(present.lineage)
      ) {
        return yield* new ProjectThreadConflict({
          reason: active.isScratch ? "scratch_project" : "not_project_thread",
          current: active.projectThreadId,
        });
      }

      const unarchived = present.archived
        ? [thread.record(new ThreadUnarchived({}))]
        : [];

      if (clearsProjectThread(active, command.threadId)) {
        return unarchived;
      }

      return Option.isSome(active.projectThreadId)
        ? yield* new ProjectThreadConflict({
            reason: "project_thread_exists",
            current: active.projectThreadId,
          })
        : [
            ...unarchived,
            project.record(
              new ProjectThreadBound({
                threadId: command.threadId,
                replaces: Option.none(),
              })
            ),
          ];
    }),
  }
) {}
