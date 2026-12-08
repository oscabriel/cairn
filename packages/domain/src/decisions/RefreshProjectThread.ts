import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  activeProject,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadBound,
  ProjectThreadConflict,
  projectThreadConflict,
} from "../aggregates/Project.ts";
import {
  archiveEvents,
  InvalidBudget,
  InvalidModeCeiling,
  LaunchRequested,
  LaunchSpec,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadExists,
  topLevelLaunch,
  WakeHeld,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";

export class RefreshProjectThread extends Domain.Command(
  "RefreshProjectThread",
  {
    middleware: [AuthMiddleware],
    input: {
      projectId: ProjectId,
      replaces: ThreadId,
      threadId: ThreadId,
      launch: LaunchSpec,
    },
    events: [
      StopRequested,
      WakeHeld,
      ThreadArchived,
      LaunchRequested,
      ProjectThreadBound,
    ],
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
      "Replace a project's project thread: archive the one it names, launch the new one and move the mark, in one commit. Refused unless replaces names the current project thread.",
  }
) {}

interface RefreshProjectThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly oldThread: Domain.Decision.Read<typeof Thread>;
  readonly newThread: Domain.Decision.Read<typeof Thread>;
}

export class RefreshProjectThreadDecision extends Domain.Decision(
  RefreshProjectThread,
  {
    reads: { project: Project, oldThread: Thread, newThread: Thread },
    keyOf: (command) => ({
      project: command.projectId,
      oldThread: command.replaces,
      newThread: command.threadId,
    }),
    decide: Effect.fn("RefreshProjectThread.decide")(function* (
      { project, oldThread, newThread }: RefreshProjectThreadReads,
      command: RefreshProjectThread
    ) {
      yield* commandBrainWide();

      const active = activeProject(project.state, command.projectId);

      if (active._tag !== "Active") {
        return yield* active;
      }

      const conflict = projectThreadConflict(
        active,
        Option.some(command.replaces)
      );

      if (Option.isSome(conflict)) {
        return yield* conflict.value;
      }

      if (newThread.state._tag === "Thread") {
        return yield* new ThreadExists({ threadId: command.threadId });
      }

      const requested = topLevelLaunch(command.projectId, command.launch);

      if (requested._tag !== "LaunchRequested") {
        return yield* requested;
      }

      const archived =
        oldThread.state._tag === "Thread" ? archiveEvents(oldThread.state) : [];

      return [
        ...archived.map((event) => oldThread.record(event)),
        newThread.record(requested),
        project.record(
          new ProjectThreadBound({
            threadId: command.threadId,
            replaces: Option.some(command.replaces),
          })
        ),
      ];
    }),
  }
) {}
