import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  activeProject,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadBound,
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

export class LaunchProjectThread extends Domain.Command(
  "LaunchProjectThread",
  {
    middleware: [AuthMiddleware],
    input: { projectId: ProjectId, threadId: ThreadId, launch: LaunchSpec },
    events: [LaunchRequested, ProjectThreadBound],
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
      "Make a folder project's first project thread: launch it and mark it on the project in one commit. Refused once the project has a project thread, which only a refresh replaces.",
  }
) {}

interface LaunchProjectThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class LaunchProjectThreadDecision extends Domain.Decision(
  LaunchProjectThread,
  {
    reads: { project: Project, thread: Thread },
    keyOf: (command) => ({
      project: command.projectId,
      thread: command.threadId,
    }),
    decide: Effect.fn("LaunchProjectThread.decide")(function* (
      { project, thread }: LaunchProjectThreadReads,
      command: LaunchProjectThread
    ) {
      yield* commandBrainWide();

      const active = activeProject(project.state, command.projectId);

      if (active._tag !== "Active") {
        return yield* active;
      }

      if (active.isScratch || Option.isSome(active.projectThreadId)) {
        return yield* new ProjectThreadConflict({
          reason: active.isScratch
            ? "scratch_project"
            : "project_thread_exists",
          current: active.projectThreadId,
        });
      }

      if (thread.state._tag === "Thread") {
        return yield* new ThreadExists({ threadId: command.threadId });
      }

      const requested = topLevelLaunch(command.projectId, command.launch);

      if (requested._tag !== "LaunchRequested") {
        return yield* requested;
      }

      return [
        thread.record(requested),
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
