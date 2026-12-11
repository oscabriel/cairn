import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  activeProject,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadConflict,
} from "../aggregates/Project.ts";
import { Settings } from "../aggregates/Settings.ts";
import {
  InvalidBudget,
  InvalidModeCeiling,
  launchWithModel,
  LaunchRequested,
  LaunchSpec,
  ModelRequired,
  Thread,
  ThreadExists,
  topLevelLaunch,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BRAIN_KEY, ProjectId, ThreadId } from "../Ids.ts";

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
      ModelRequired,
      Forbidden,
    ],
  },
  {
    description:
      "Launch a scratch thread in the scratch project, on the model it names or else the last used model, refused when there is neither. A folder project's top-level threads come only from its first launch or a refresh, so it refuses any other project.",
  }
) {}

interface LaunchScratchThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
  readonly settings: Domain.Decision.Read<typeof Settings>;
}

export class LaunchScratchThreadDecision extends Domain.Decision(
  LaunchScratchThread,
  {
    reads: { project: Project, thread: Thread, settings: Settings },
    keyOf: (command) => ({
      project: command.projectId,
      thread: command.threadId,
      settings: BRAIN_KEY,
    }),
    decide: Effect.fn("LaunchScratchThread.decide")(function* (
      { project, thread, settings }: LaunchScratchThreadReads,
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

      const launch = launchWithModel(
        command.threadId,
        command.launch,
        settings.state.lastUsedModel
      );

      if (launch instanceof ModelRequired) {
        return yield* launch;
      }

      const requested = topLevelLaunch(
        command.projectId,
        launch,
        Option.none()
      );

      return requested._tag === "LaunchRequested"
        ? [thread.record(requested)]
        : yield* requested;
    }),
  }
) {}
