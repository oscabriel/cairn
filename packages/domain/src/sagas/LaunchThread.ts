import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import {
  isScratchProject,
  Project,
  projectTitleOf,
} from "../aggregates/Project.ts";
import { Settings } from "../aggregates/Settings.ts";
import { LaunchRequested, MarkLaunched, Thread } from "../aggregates/Thread.ts";
import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "../Ids.ts";
import {
  HarnessFailed,
  PiHarnessPort,
  RequestId,
  requestIdOf,
  WorkspaceFailed,
  WorkspacePort,
} from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import {
  ModelSpec,
  OptionFromAbsentOrNull,
  Permissions,
  ThreadLineage,
  threadRoleOf,
  withAllowedTools,
  Workspace,
} from "../Types.ts";
import {
  launchStillWanted,
  recordLaunchFailure,
  recordLaunchStopped,
} from "./LaunchFailure.ts";
import { isSubagentLaunch } from "./StartSubagent.ts";

export const LaunchThreadInput = {
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  origin: OptionFromAbsentOrNull(BrainId),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: Workspace,
  permissions: Permissions,
  requestId: RequestId,
};

export type LaunchThreadPayload = Schema.Struct.Type<
  typeof LaunchThreadInput
> & { readonly key: ThreadId };

export class LaunchThread extends Domain.Saga(
  "LaunchThread",
  { key: ThreadId, input: LaunchThreadInput },
  {
    description:
      "Launch a thread that is not a subagent: prepare its workspace, open its conversation (with this brain's standing allows when it has no parent: a judge and a workflow node open with what their launch names), mark it launched with its workspace, then send its first turn when it continues another thread. A thread with no lineage has nothing to continue, so its first run starts with its first message. A stop or archive that lands first wins: the launch releases the workspace and records a stopped run instead. On failure it releases the workspace and records the failed run.",
  }
) {}

export const LaunchThreadLive = LaunchThread.toLayer(
  Effect.gen(function* () {
    const workspaces = yield* WorkspacePort;
    const harness = yield* PiHarnessPort;
    const threads = yield* Thread;
    const projects = yield* Project;
    const settings = yield* Settings;
    const recordFailure = recordLaunchFailure(threads);
    const recordStopped = recordLaunchStopped(threads);

    const compensate = (
      threadId: ThreadId,
      errorClass: HarnessFailed["failureClass"]
    ) =>
      Activity.make({
        name: "compensate-launch",
        execute: Effect.gen(function* () {
          yield* workspaces.release(threadId);
          yield* recordFailure(threadId, errorClass);
        }),
      });

    const abandon = (threadId: ThreadId) =>
      Activity.make({
        name: "abandon-launch",
        execute: Effect.gen(function* () {
          yield* workspaces.release(threadId);
          yield* recordStopped(threadId);
        }),
      });

    const launch = (payload: LaunchThreadPayload) =>
      Effect.gen(function* () {
        const workspace = yield* Activity.make({
          name: "prepare-workspace",
          success: Workspace,
          error: WorkspaceFailed,
          execute: workspaces.prepare({
            threadId: payload.key,
            projectId: payload.projectId,
            workspace: payload.workspace,
          }),
        });

        if (!(yield* launchStillWanted(threads, payload.key, "open"))) {
          yield* abandon(payload.key);
          return;
        }

        yield* Activity.make({
          name: "open-conversation",
          error: HarnessFailed,
          execute: Effect.gen(function* () {
            const project = yield* projects.get(Project.ref(payload.projectId));
            const standing = yield* settings.get(BRAIN_KEY);

            yield* harness.open({
              threadId: payload.key,
              projectId: payload.projectId,
              lineage: payload.lineage,
              role: threadRoleOf(payload.lineage, isScratchProject(project)),
              origin: payload.origin,
              projectTitle: projectTitleOf(project),
              model: payload.model,
              workspace,
              permissions: Option.isNone(payload.lineage)
                ? withAllowedTools(
                    payload.permissions,
                    standing.alwaysAllowedTools
                  )
                : payload.permissions,
            });
          }),
        });
        yield* Activity.make({
          name: "mark-launched",
          execute: threads
            .send(new MarkLaunched({ threadId: payload.key, workspace }))
            .pipe(
              Effect.asVoid,
              Effect.catchTags({
                ThreadNotFound: skipBecause("thread launch not marked"),
                ThreadArchivedError: skipBecause("thread launch not marked"),
              })
            ),
        });

        if (Option.isNone(payload.lineage)) {
          return;
        }

        if (!(yield* launchStillWanted(threads, payload.key, "submit"))) {
          yield* abandon(payload.key);
          return;
        }

        yield* Activity.make({
          name: "submit-first-turn",
          error: HarnessFailed,
          execute: harness.submitTurn({
            threadId: payload.key,
            requestId: payload.requestId,
            kind: "initial",
            inputKind: "brain",
            text: Option.none(),
            attachments: [],
          }),
        });
      });

    return Effect.fn("LaunchThread.run")(function* (
      payload: LaunchThreadPayload
    ) {
      yield* launch(payload).pipe(
        Effect.catchTags({
          WorkspaceFailed: () => compensate(payload.key, "unknown"),
          HarnessFailed: (error) => compensate(payload.key, error.failureClass),
        })
      );
    });
  })
);

export class LaunchThreadOnLaunch extends Domain.Policy(
  "LaunchThreadOnLaunch",
  { from: Thread, on: [LaunchRequested] },
  {
    description:
      "Start the LaunchThread saga for every launch that is not a subagent's; StartSubagentOnLaunch takes the subagents.",
  }
) {}

export const LaunchThreadOnLaunchLive = LaunchThreadOnLaunch.toLayer(
  Effect.gen(function* () {
    const launches = yield* LaunchThread;

    return Effect.fn("LaunchThreadOnLaunch.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      if (!isSubagentLaunch(event.lineage)) {
        yield* launches.start(source, {
          projectId: event.projectId,
          lineage: event.lineage,
          origin: event.origin,
          model: event.model,
          workspace: event.workspace,
          permissions: event.permissions,
          requestId: requestIdOf(envelope, "first-turn"),
        });
      }
    });
  })
);
