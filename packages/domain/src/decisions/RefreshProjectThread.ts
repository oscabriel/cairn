import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  activeProject,
  Project,
  ProjectNotFound,
  ProjectRemovedError,
  ProjectThreadBound,
  ProjectThreadConflict,
  projectThreadConflict,
} from "../aggregates/Project.ts";
import { Settings } from "../aggregates/Settings.ts";
import {
  archiveEvents,
  forkedLaunch,
  ForkEntry,
  InvalidBudget,
  InvalidModeCeiling,
  launchWithModel,
  LaunchRequested,
  LaunchSpec,
  ModelRequired,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadExists,
  topLevelLaunch,
  WakeHeld,
} from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BRAIN_KEY, ProjectId, ThreadId } from "../Ids.ts";
import { OptionFromAbsentOrNull } from "../Types.ts";

export class ForkSourceNotLaunched extends Domain.Rejection(
  "ForkSourceNotLaunched",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class RefreshProjectThread extends Domain.Command(
  "RefreshProjectThread",
  {
    middleware: [AuthMiddleware],
    input: {
      projectId: ProjectId,
      replaces: ThreadId,
      threadId: ThreadId,
      launch: LaunchSpec,
      forkFrom: OptionFromAbsentOrNull(ForkEntry).pipe(
        Schema.withConstructorDefault(Effect.succeedNone)
      ),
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
      ForkSourceNotLaunched,
      InvalidModeCeiling,
      InvalidBudget,
      ModelRequired,
      Forbidden,
    ],
  },
  {
    description:
      "Replace a project's project thread: archive the one it names, launch the new one (on the model it names, or else the last used model) and move the mark, in one commit. With forkFrom, the new thread's conversation is a fork of the old one's that keeps its entries up to and including that entry. Refused unless replaces names the current project thread, and a fork unless that thread was launched.",
  }
) {}

const forkSourceProblem = (
  replaced: ThreadState,
  threadId: ThreadId
): Option.Option<ForkSourceNotLaunched> =>
  replaced._tag === "Thread" && replaced.launched
    ? Option.none()
    : Option.some(new ForkSourceNotLaunched({ threadId }));

interface RefreshProjectThreadReads {
  readonly project: Domain.Decision.Read<typeof Project>;
  readonly oldThread: Domain.Decision.Read<typeof Thread>;
  readonly newThread: Domain.Decision.Read<typeof Thread>;
  readonly settings: Domain.Decision.Read<typeof Settings>;
}

export class RefreshProjectThreadDecision extends Domain.Decision(
  RefreshProjectThread,
  {
    reads: {
      project: Project,
      oldThread: Thread,
      newThread: Thread,
      settings: Settings,
    },
    keyOf: (command) => ({
      project: command.projectId,
      oldThread: command.replaces,
      newThread: command.threadId,
      settings: BRAIN_KEY,
    }),
    decide: Effect.fn("RefreshProjectThread.decide")(function* (
      { project, oldThread, newThread, settings }: RefreshProjectThreadReads,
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

      if (Option.isSome(command.forkFrom)) {
        const problem = forkSourceProblem(oldThread.state, command.replaces);

        if (Option.isSome(problem)) {
          return yield* problem.value;
        }
      }

      const launch = launchWithModel(
        command.threadId,
        command.launch,
        settings.state.lastUsedModel
      );

      if (launch instanceof ModelRequired) {
        return yield* launch;
      }

      const requested = topLevelLaunch(command.projectId, launch);

      if (requested._tag !== "LaunchRequested") {
        return yield* requested;
      }

      const archived =
        oldThread.state._tag === "Thread" ? archiveEvents(oldThread.state) : [];
      const launched = Option.match(command.forkFrom, {
        onNone: () => requested,
        onSome: ({ entryId }) =>
          forkedLaunch(requested, { threadId: command.replaces, entryId }),
      });

      return [
        ...archived.map((event) => oldThread.record(event)),
        newThread.record(launched),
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
