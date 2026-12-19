import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import {
  isScratchProject,
  Project,
  projectTitleOf,
} from "../aggregates/Project.ts";
import { Settings } from "../aggregates/Settings.ts";
import {
  ForkPoint,
  LaunchRequested,
  LaunchRetried,
  MarkLaunched,
  Thread,
} from "../aggregates/Thread.ts";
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
  DisplayText,
  LocalWorkspace,
  localWorkspaceOf,
  ModelSpec,
  OptionFromAbsentOrNull,
  Permissions,
  ThreadLineage,
  threadRoleOf,
  TrimmedNonEmptyString,
  withAllowedTools,
} from "../Types.ts";
import type { PeerOrigin } from "../Types.ts";
import {
  harnessLaunchFailure,
  launchStillWanted,
  recordLaunchFailure,
  recordLaunchStopped,
  workspaceLaunchFailure,
} from "./LaunchFailure.ts";
import type { LaunchFailure } from "./LaunchFailure.ts";
import { launchPermissions } from "./LaunchPermissions.ts";
import { isSubagentLaunch } from "./StartSubagent.ts";

export const LaunchKey = TrimmedNonEmptyString.pipe(Schema.brand("LaunchKey"));

export type LaunchKey = typeof LaunchKey.Type;

export const firstLaunchKeyOf = (threadId: ThreadId): LaunchKey =>
  LaunchKey.make(threadId);

export const retriedLaunchKeyOf = (
  threadId: ThreadId,
  retry: { readonly seq: number }
): LaunchKey => LaunchKey.make(`${threadId}:retry:${String(retry.seq)}`);

export const LaunchThreadInput = {
  threadId: OptionFromAbsentOrNull(ThreadId),
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  origin: OptionFromAbsentOrNull(BrainId),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: LocalWorkspace,
  permissions: Permissions,
  requestId: RequestId,
  forkFrom: OptionFromAbsentOrNull(ForkPoint),
};

export type LaunchThreadPayload = Schema.Struct.Type<
  typeof LaunchThreadInput
> & { readonly key: LaunchKey };

export const launchedThreadOf = (payload: LaunchThreadPayload): ThreadId =>
  Option.getOrElse(payload.threadId, () => ThreadId.make(payload.key));

export class LaunchThread extends Domain.Saga(
  "LaunchThread",
  { key: LaunchKey, input: LaunchThreadInput },
  {
    description:
      "Launch a thread that is not a subagent, once for its launch and once more for each retry of a launch that failed: prepare its workspace, open its conversation, or fork it from the entry of the thread its launch names, with the permissions the thread has when it opens, not the ones its launch named, so a mode chosen while it prepared holds from its first call (with this brain's standing allows added when it has no parent; a judge and a workflow node get none), then check them against the thread once more and mark it launched with its workspace, then send its first turn when it continues another thread. A thread with no lineage has nothing to continue, so its first run starts with its first message. A stop or archive that lands first wins: the launch releases the workspace and records a stopped run instead. On failure it releases the workspace and records the failed run, with the end of a failed worktree setup's output, why its workspace could not be prepared, or that the fork could not be made as its detail; a retry forks again.",
  }
) {}

interface LaunchedThread {
  readonly projectId: ProjectId;
  readonly lineage: Option.Option<ThreadLineage>;
  readonly origin: PeerOrigin;
  readonly model: Option.Option<ModelSpec>;
  readonly workspace: LocalWorkspace;
  readonly permissions: Permissions;
  readonly forkFrom: Option.Option<ForkPoint>;
}

const FORK_FAILURE_TEXT = DisplayText.make(
  "The brain could not copy the earlier thread's conversation up to the chosen message, so this thread has no conversation yet. Try again, or refresh this thread to start one without the earlier conversation."
);

const launchFailureOf = (error: HarnessFailed): LaunchFailure =>
  error.operation === "fork"
    ? {
        ...harnessLaunchFailure(error),
        errorDetail: Option.some(FORK_FAILURE_TEXT),
      }
    : harnessLaunchFailure(error);

const launchInputOf = (
  threadId: ThreadId,
  thread: Omit<LaunchedThread, "workspace">,
  workspace: LocalWorkspace,
  requestId: RequestId
) => ({
  threadId: Option.some(threadId),
  projectId: thread.projectId,
  lineage: thread.lineage,
  origin: thread.origin,
  model: thread.model,
  workspace,
  permissions: thread.permissions,
  requestId,
  forkFrom: thread.forkFrom,
});

export const LaunchThreadLive = LaunchThread.toLayer(
  Effect.gen(function* () {
    const workspaces = yield* WorkspacePort;
    const harness = yield* PiHarnessPort;
    const threads = yield* Thread;
    const projects = yield* Project;
    const settings = yield* Settings;
    const recordFailure = recordLaunchFailure(threads);
    const recordStopped = recordLaunchStopped(threads);
    const permissions = launchPermissions(threads, harness);

    const compensate = (threadId: ThreadId, failure: LaunchFailure) =>
      Activity.make({
        name: "compensate-launch",
        execute: Effect.gen(function* () {
          yield* workspaces.release(threadId);
          yield* recordFailure(threadId, failure);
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

    const launch = (threadId: ThreadId, payload: LaunchThreadPayload) =>
      Effect.gen(function* () {
        const workspace = yield* Activity.make({
          name: "prepare-workspace",
          success: LocalWorkspace,
          error: WorkspaceFailed,
          execute: workspaces.prepare({
            threadId,
            projectId: payload.projectId,
            workspace: payload.workspace,
          }),
        });

        if (!(yield* launchStillWanted(threads, threadId, "open"))) {
          yield* abandon(threadId);
          return;
        }

        const conversationSpec = Effect.gen(function* () {
          const project = yield* projects.get(Project.ref(payload.projectId));
          const standing = yield* settings.get(BRAIN_KEY);
          const recorded = yield* permissions.current(
            threadId,
            payload.permissions
          );

          return {
            recorded,
            spec: {
              threadId,
              projectId: payload.projectId,
              lineage: payload.lineage,
              role: threadRoleOf(payload.lineage, isScratchProject(project)),
              origin: payload.origin,
              projectTitle: projectTitleOf(project),
              model: payload.model,
              workspace,
              permissions: Option.isNone(payload.lineage)
                ? withAllowedTools(recorded, standing.alwaysAllowedTools)
                : recorded,
            },
          };
        });

        yield* Option.match(payload.forkFrom, {
          onNone: () =>
            Activity.make({
              name: "open-conversation",
              error: HarnessFailed,
              execute: Effect.gen(function* () {
                const { recorded, spec } = yield* conversationSpec;

                yield* harness.open(spec);
                yield* permissions.reconcile(threadId, recorded);
              }),
            }),
          onSome: (from) =>
            Activity.make({
              name: "fork-conversation",
              error: HarnessFailed,
              execute: Effect.gen(function* () {
                const { recorded, spec } = yield* conversationSpec;

                yield* harness.fork(from, spec);
                yield* permissions.reconcile(threadId, recorded);
                yield* Effect.logInfo("thread forked").pipe(
                  Effect.annotateLogs({
                    event: "thread forked",
                    threadId,
                    forkedFrom: from.threadId,
                    entryId: from.entryId,
                  })
                );
              }),
            }),
        });
        yield* Activity.make({
          name: "mark-launched",
          execute: threads.send(new MarkLaunched({ threadId, workspace })).pipe(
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

        if (!(yield* launchStillWanted(threads, threadId, "submit"))) {
          yield* abandon(threadId);
          return;
        }

        yield* Activity.make({
          name: "submit-first-turn",
          error: HarnessFailed,
          execute: harness.submitTurn({
            threadId,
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
      const threadId = launchedThreadOf(payload);

      yield* launch(threadId, payload).pipe(
        Effect.catchTags({
          WorkspaceFailed: (error) =>
            compensate(threadId, workspaceLaunchFailure(error)),
          HarnessFailed: (error) =>
            compensate(threadId, launchFailureOf(error)),
        })
      );
    });
  })
);

export class LaunchThreadOnLaunch extends Domain.Policy(
  "LaunchThreadOnLaunch",
  { from: Thread, on: [LaunchRequested, LaunchRetried] },
  {
    description:
      "Start the LaunchThread saga for every launch that is not a subagent's, and again under a new key for each retry, from the thread's record as it stands, so a retry opens on the model, workspace and permissions the thread has now; StartSubagentOnLaunch takes the subagents.",
  }
) {}

export const LaunchThreadOnLaunchLive = LaunchThreadOnLaunch.toLayer(
  Effect.gen(function* () {
    const launches = yield* LaunchThread;
    const threads = yield* Thread;

    return Effect.fn("LaunchThreadOnLaunch.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      const requestId = requestIdOf(envelope, "first-turn");

      if (event._tag === "LaunchRequested") {
        const workspace = localWorkspaceOf(event.workspace);

        if (!isSubagentLaunch(event.lineage) && Option.isSome(workspace)) {
          yield* launches.start(
            firstLaunchKeyOf(source.id),
            launchInputOf(source.id, event, workspace.value, requestId)
          );
        }

        return;
      }

      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag !== "Thread" || isSubagentLaunch(thread.lineage)) {
        return;
      }

      const workspace = localWorkspaceOf(thread.workspace);

      if (Option.isSome(workspace)) {
        yield* launches.start(
          retriedLaunchKeyOf(source.id, envelope),
          launchInputOf(source.id, thread, workspace.value, requestId)
        );
      }
    });
  })
);
