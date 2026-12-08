import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import {
  activeProject,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadConflict,
} from "../aggregates/Project.ts";
import {
  InvalidBudget,
  InvalidModeCeiling,
  LaunchRequested,
  LaunchSpec,
  Thread,
  ThreadExists,
  topLevelLaunch,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";

export class LaunchScratchThread extends Domain.Command(
  "LaunchScratchThread",
  {
    middleware: [AuthMiddleware],
    input: { projectId: ProjectId, threadId: ThreadId, launch: LaunchSpec },
    events: [LaunchRequested],
    rejects: [
      ProjectNotFound,
      ProjectRemovedError,
      ProjectThreadConflict,
      ThreadExists,
      InvalidModeCeiling,
      InvalidBudget,
      Forbidden,
    ],
  },
  {
    description:
      "Launch a scratch thread in the scratch project. A folder project's top-level threads come only from its first launch or a refresh, so it refuses any other project.",
  }
) {}

interface LaunchScratchThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class LaunchScratchThreadDecision extends Domain.Decision(
  LaunchScratchThread,
  {
    reads: { project: Project, thread: Thread },
    keyOf: (command) => ({
      project: command.projectId,
      thread: command.threadId,
    }),
    decide: Effect.fn("LaunchScratchThread.decide")(function* (
      { project, thread }: LaunchScratchThreadReads,
      command: LaunchScratchThread
    ) {
      yield* commandBrainWide();

      const active = activeProject(project.state, command.projectId);

      if (active._tag !== "Active") {
        return yield* active;
      }

      if (!active.isScratch) {
        return yield* new ProjectThreadConflict({
          reason: "folder_project",
          current: active.projectThreadId,
        });
      }

      if (thread.state._tag === "Thread") {
        return yield* new ThreadExists({ threadId: command.threadId });
      }

      const requested = topLevelLaunch(command.projectId, command.launch);

      return requested._tag === "LaunchRequested"
        ? [thread.record(requested)]
        : yield* requested;
    }),
  }
) {}
