import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";
import type { WorkflowEngine } from "effect/workflow";

import { Capacity, ReleaseSlot } from "../aggregates/Capacity.ts";
import { Project, projectTitleOf } from "../aggregates/Project.ts";
import { LaunchRequested, MarkLaunched, Thread } from "../aggregates/Thread.ts";
import { ProjectId, ThreadId } from "../Ids.ts";
import type { BrainId } from "../Ids.ts";
import {
  HarnessFailed,
  ModelAvailability,
  ModelCatalogPort,
  PeerDelegationFailed,
  PeerDelegationPort,
  PiHarnessPort,
  RequestId,
  requestIdOf,
  WorkspaceFailed,
  WorkspacePort,
} from "../Ports.ts";
import type { ModelUnavailableReason } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import {
  BriefText,
  Budget,
  DoneWhenCommand,
  ModelSpec,
  OptionFromAbsentOrNull,
  PeerOrigin,
  Permissions,
  ThreadLineage,
  threadRoleOf,
  Title,
  Workspace,
} from "../Types.ts";
import type { RunFailureClass } from "../Types.ts";
import {
  harnessLaunchFailure,
  launchStillWanted,
  recordLaunchFailure,
  recordLaunchStopped,
  workspaceLaunchFailure,
} from "./LaunchFailure.ts";
import type { LaunchFailure } from "./LaunchFailure.ts";

export const subagentLineage = (
  lineage: Option.Option<ThreadLineage>
): Option.Option<ThreadLineage> =>
  Option.filter(lineage, (found) => found.relation === "subagent");

export const isSubagentLaunch = (
  lineage: Option.Option<ThreadLineage>
): boolean => Option.isSome(subagentLineage(lineage));

export const StartSubagentInput = {
  projectId: ProjectId,
  lineage: ThreadLineage,
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromNullOr(ModelSpec),
  workspace: Workspace,
  origin: PeerOrigin,
  permissions: Permissions,
  budget: Budget,
  initialPrompt: OptionFromAbsentOrNull(BriefText),
  doneWhen: OptionFromAbsentOrNull(DoneWhenCommand),
  requestId: RequestId,
};

export type StartSubagentPayload = Schema.Struct.Type<
  typeof StartSubagentInput
> & { readonly key: ThreadId };

export class StartSubagent extends Domain.Saga(
  "StartSubagent",
  { key: ThreadId, input: StartSubagentInput },
  {
    description:
      "Start a subagent, approved or spawned: check its model, then prepare its workspace and open its conversation here, or delegate it to the peer brain that runs its model with its brief, marking it launched before its brief is sent as its first input; a launch with no brief text continues its empty conversation. A stop or archive that lands first wins: the start frees its slot and workspace and records a stopped run. On failure it frees its slot and records the failed run, with the end of a failed worktree setup's output or why its workspace could not be prepared as its detail, and the run's settlement tells the parent.",
  }
) {}

const failureClassOf = (reason: ModelUnavailableReason): RunFailureClass =>
  reason === "plan_window_closed" ? "usage_limit" : "provider_error";

const peerTarget = (
  availability: ModelAvailability,
  origin: PeerOrigin
): Option.Option<BrainId> =>
  availability._tag === "OnPeer" && Option.isNone(origin)
    ? Option.some(availability.brainId)
    : Option.none();

export const StartSubagentLive = StartSubagent.toLayer(
  Effect.gen(function* () {
    const workspaces = yield* WorkspacePort;
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const catalog = yield* ModelCatalogPort;
    const threads = yield* Thread;
    const projects = yield* Project;
    const capacity = yield* Capacity;
    const recordFailure = recordLaunchFailure(threads);
    const recordStopped = recordLaunchStopped(threads);

    const markLaunched = (threadId: ThreadId, workspace: Workspace) =>
      Activity.make({
        name: "mark-launched",
        execute: threads.send(new MarkLaunched({ threadId, workspace })).pipe(
          Effect.asVoid,
          Effect.catchTags({
            ThreadNotFound: skipBecause("subagent launch not marked"),
            ThreadArchivedError: skipBecause("subagent launch not marked"),
          })
        ),
      });

    const freeSlotAndWorkspace = (threadId: ThreadId) =>
      Effect.gen(function* () {
        yield* capacity
          .send(new ReleaseSlot({ threadId }))
          .pipe(
            Effect.asVoid,
            Effect.catchTag(
              "SlotNotReserved",
              skipBecause("subagent held no slot")
            )
          );
        yield* workspaces.release(threadId);
      });

    const compensate = (threadId: ThreadId, failure: LaunchFailure) =>
      Activity.make({
        name: "compensate-launch",
        execute: Effect.gen(function* () {
          yield* freeSlotAndWorkspace(threadId);
          yield* recordFailure(threadId, failure);
        }),
      });

    const compensateWith = (
      threadId: ThreadId,
      reason: LaunchFailure["reason"],
      errorClass: RunFailureClass
    ) =>
      compensate(threadId, { reason, errorClass, errorDetail: Option.none() });

    const abandon = (threadId: ThreadId) =>
      Activity.make({
        name: "abandon-launch",
        execute: Effect.gen(function* () {
          yield* freeSlotAndWorkspace(threadId);
          yield* recordStopped(threadId);
        }),
      });

    const launchOnPeer = (payload: StartSubagentPayload, brainId: BrainId) =>
      Effect.gen(function* () {
        if (!(yield* launchStillWanted(threads, payload.key, "delegate"))) {
          yield* abandon(payload.key);
          return;
        }

        yield* markLaunched(payload.key, payload.workspace);
        yield* Activity.make({
          name: "delegate-to-peer",
          error: PeerDelegationFailed,
          execute: peers.launch({
            brainId,
            threadId: payload.key,
            projectId: payload.projectId,
            lineage: payload.lineage,
            title: payload.title,
            model: payload.model,
            workspace: payload.workspace,
            permissions: payload.permissions,
            budget: payload.budget,
            initialPrompt: payload.initialPrompt,
            doneWhen: payload.doneWhen,
            requestId: payload.requestId,
          }),
        });
      });

    const launchHere = (payload: StartSubagentPayload) =>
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
            yield* harness.open({
              threadId: payload.key,
              projectId: payload.projectId,
              lineage: Option.some(payload.lineage),
              role: threadRoleOf(Option.some(payload.lineage), false),
              origin: payload.origin,
              projectTitle: projectTitleOf(project),
              model: payload.model,
              workspace,
              permissions: payload.permissions,
            });
          }),
        });
        yield* markLaunched(payload.key, workspace);

        if (!(yield* launchStillWanted(threads, payload.key, "submit"))) {
          yield* abandon(payload.key);
          return;
        }

        yield* Activity.make({
          name: "submit-brief",
          error: HarnessFailed,
          execute: harness.submitTurn({
            threadId: payload.key,
            requestId: payload.requestId,
            kind: "initial",
            inputKind: "brain",
            text: payload.initialPrompt,
            attachments: [],
          }),
        });
      });

    const checkModel = (model: Option.Option<ModelSpec>) =>
      Option.match(model, {
        onNone: () => Effect.succeed<ModelAvailability>({ _tag: "Runnable" }),
        onSome: (spec) =>
          Activity.make({
            name: "check-model",
            success: ModelAvailability,
            execute: catalog.check(spec),
          }),
      });

    return Effect.fn("StartSubagent.run")(function* (
      payload: StartSubagentPayload
    ) {
      const threadId = payload.key;
      const availability = yield* checkModel(payload.model);

      if (availability._tag === "Unavailable") {
        return yield* compensateWith(
          threadId,
          "model_unavailable",
          failureClassOf(availability.reason)
        );
      }

      const target = peerTarget(availability, payload.origin);

      const launch: Effect.Effect<
        void,
        WorkspaceFailed | HarnessFailed | PeerDelegationFailed,
        WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance
      > = Option.isSome(target)
        ? launchOnPeer(payload, target.value)
        : launchHere(payload);

      return yield* launch.pipe(
        Effect.catchTags({
          WorkspaceFailed: (error) =>
            compensate(threadId, workspaceLaunchFailure(error)),
          HarnessFailed: (error) =>
            compensate(threadId, harnessLaunchFailure(error)),
          PeerDelegationFailed: () =>
            compensateWith(
              threadId,
              "peer_delegation_failed",
              "transport_error"
            ),
        })
      );
    });
  })
);

export class StartSubagentOnLaunch extends Domain.Policy(
  "StartSubagentOnLaunch",
  { from: Thread, on: [LaunchRequested] },
  {
    description:
      "Start the StartSubagent saga for every launch whose lineage makes it a subagent; LaunchThreadOnLaunch takes every other launch.",
  }
) {}

export const StartSubagentOnLaunchLive = StartSubagentOnLaunch.toLayer(
  Effect.gen(function* () {
    const starts = yield* StartSubagent;

    return Effect.fn("StartSubagentOnLaunch.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      const lineage = subagentLineage(event.lineage);

      if (Option.isSome(lineage)) {
        yield* starts.start(source, {
          projectId: event.projectId,
          lineage: lineage.value,
          title: event.title,
          model: event.model,
          workspace: event.workspace,
          origin: event.origin,
          permissions: event.permissions,
          budget: event.budget,
          initialPrompt: event.initialPrompt,
          doneWhen: event.doneWhen,
          requestId: requestIdOf(envelope, "brief"),
        });
      }
    });
  })
);
