import * as Domain from "@alchemy.run/domain";
import { Cause, Effect, Option, Result, Schema } from "effect";
import { Activity } from "effect/workflow";
import type { WorkflowEngine } from "effect/workflow";

import { Capacity, ReleaseSlot } from "../aggregates/Capacity.ts";
import { Project, projectTitleOf } from "../aggregates/Project.ts";
import { LaunchRequested, MarkLaunched, Thread } from "../aggregates/Thread.ts";
import { ProjectId, ThreadId } from "../Ids.ts";
import type { BrainId } from "../Ids.ts";
import { restrictOnPeer } from "../policies/RestrictOnPeer.ts";
import {
  HandFailed,
  HandPort,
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
  isReadOnlyMode,
  LocalWorkspace,
  ModelSpec,
  OptionFromAbsentOrNull,
  PeerOrigin,
  Permissions,
  ThreadLineage,
  threadRoleOf,
  Title,
  Workspace,
} from "../Types.ts";
import type { HandFolder, RunFailureClass } from "../Types.ts";
import {
  handLaunchFailure,
  harnessLaunchFailure,
  launchStillWanted,
  readOnlyWorktreeFailure,
  ReadOnlyWorktreeRefused,
  recordLaunchFailure,
  recordLaunchStopped,
  workspaceLaunchFailure,
} from "./LaunchFailure.ts";
import type { LaunchFailure } from "./LaunchFailure.ts";
import { launchPermissions } from "./LaunchPermissions.ts";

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
      "Start a subagent, approved or spawned: when it is placed in a folder on a hand, open its conversation here with no model, so nothing can run it on this brain, and give the hand its brief as the first run; otherwise check its model, then prepare its workspace and open its conversation here, or delegate it to the peer brain that runs its model with its brief, marking it launched before its brief is sent as its first input; a launch with no brief text continues its empty conversation. It opens or delegates with the permissions the subagent has at that moment, not the ones its spawn named, so a mode the user chose while it prepared holds from its first call; here it checks them against the subagent once more before the brief is sent. Once its delegation has gone out, whether or not that brain took it, a subagent that is read only by then gets read only from that brain, or is stopped with a note to its parent when that brain does not take it, a stop already asked being sent to that brain again, unless it was spawned read only, as every delegation of it then carried read only. A subagent spawned into a worktree that is read only by the time its workspace would be prepared, or by the time its delegation would first go out, fails to start without either, as a read-only spawn into a worktree is refused, so the project's worktree setup script never runs for it. A stop or archive that lands first wins: the start frees its slot and workspace and records a stopped run. On failure it frees its slot and records the failed run, with the end of a failed worktree setup's output or why its workspace could not be prepared as its detail, and the run's settlement tells the parent.",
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

type LocalPayload = StartSubagentPayload & {
  readonly workspace: LocalWorkspace;
};

type Started = Effect.Effect<
  void,
  | WorkspaceFailed
  | HarnessFailed
  | PeerDelegationFailed
  | ReadOnlyWorktreeRefused
  | HandFailed,
  WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance
>;

const readOnlyWorktree = (
  payload: StartSubagentPayload,
  chosen: Permissions
): boolean =>
  isReadOnlyMode(chosen.mode) && payload.workspace._tag === "GitWorktree";

export const StartSubagentLive = StartSubagent.toLayer(
  Effect.gen(function* () {
    const workspaces = yield* WorkspacePort;
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const hands = yield* HandPort;
    const catalog = yield* ModelCatalogPort;
    const threads = yield* Thread;
    const projects = yield* Project;
    const capacity = yield* Capacity;
    const recordFailure = recordLaunchFailure(threads);
    const recordStopped = recordLaunchStopped(threads);
    const permissions = launchPermissions(threads, harness);
    const restrict = restrictOnPeer(threads, peers, harness, "StartSubagent");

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

    const delegateToPeer = (payload: LocalPayload, brainId: BrainId) =>
      Activity.make({
        name: "delegate-to-peer",
        error: Schema.Union([PeerDelegationFailed, ReadOnlyWorktreeRefused]),
        execute: Effect.gen(function* () {
          const placed = yield* peers
            .placementOf(payload.key)
            .pipe(Effect.orDie);
          const now = yield* permissions.current(
            payload.key,
            payload.permissions
          );

          if (Option.isNone(placed) && readOnlyWorktree(payload, now)) {
            return yield* new ReadOnlyWorktreeRefused({
              threadId: payload.key,
            });
          }

          return yield* peers.launch({
            brainId,
            threadId: payload.key,
            projectId: payload.projectId,
            lineage: payload.lineage,
            title: payload.title,
            model: payload.model,
            workspace: payload.workspace,
            permissions: now,
            budget: payload.budget,
            initialPrompt: payload.initialPrompt,
            doneWhen: payload.doneWhen,
            requestId: payload.requestId,
          });
        }),
      });

    const restrictAfterDelegation = (
      threadId: ThreadId,
      delegationFailed: boolean
    ) =>
      Activity.make({
        name: "restrict-on-peer",
        execute: Effect.gen(function* () {
          const placed = yield* peers.placementOf(threadId).pipe(Effect.orDie);
          const thread = yield* threads.get(threadId).pipe(Effect.orDie);

          if (
            Option.isSome(placed) &&
            thread._tag === "Thread" &&
            isReadOnlyMode(thread.permissions.mode) &&
            !isReadOnlyMode(thread.modeCeiling)
          ) {
            yield* restrict({ threadId, brainId: placed.value });
          }
        }).pipe(
          Effect.catchCauseIf(
            (cause) => delegationFailed && Cause.hasDies(cause),
            (cause) =>
              Effect.logError(
                "StartSubagent could not finish read only on the peer brain after its delegation failed; the failed launch is still recorded and its slot freed. Check that brain for a run of this thread."
              ).pipe(
                Effect.annotateLogs({
                  event: "peer_read_only_after_failed_delegation_died",
                  threadId,
                  cause: Cause.pretty(cause),
                })
              )
          )
        ),
      });

    const launchOnPeer = (payload: LocalPayload, brainId: BrainId) =>
      Effect.gen(function* () {
        if (!(yield* launchStillWanted(threads, payload.key, "delegate"))) {
          return yield* abandon(payload.key);
        }

        yield* markLaunched(payload.key, {
          ...payload.workspace,
          path: Option.none(),
        });

        const delegated = yield* Effect.result(
          delegateToPeer(payload, brainId)
        );

        yield* restrictAfterDelegation(
          payload.key,
          Result.isFailure(delegated)
        );

        return yield* Effect.fromResult(delegated);
      });

    const launchOnHand = (payload: StartSubagentPayload, place: HandFolder) =>
      Effect.gen(function* () {
        if (!(yield* launchStillWanted(threads, payload.key, "open"))) {
          yield* abandon(payload.key);

          return;
        }

        yield* Activity.make({
          name: "open-on-hand",
          error: HandFailed,
          execute: Effect.gen(function* () {
            const project = yield* projects.get(Project.ref(payload.projectId));

            yield* hands.open({
              threadId: payload.key,
              lineage: payload.lineage,
              role: threadRoleOf(Option.some(payload.lineage), false),
              projectTitle: projectTitleOf(project),
              place,
              permissions: yield* permissions.current(
                payload.key,
                payload.permissions
              ),
            });
            yield* hands.setPermissions({
              threadId: payload.key,
              permissions: yield* permissions.current(
                payload.key,
                payload.permissions
              ),
            });
          }),
        });
        yield* markLaunched(payload.key, place);

        if (!(yield* launchStillWanted(threads, payload.key, "submit"))) {
          yield* abandon(payload.key);

          return;
        }

        yield* Activity.make({
          name: "begin-on-hand",
          error: HandFailed,
          execute: Option.match(payload.initialPrompt, {
            onNone: () => Effect.void,
            onSome: (text) =>
              hands.begin({
                threadId: payload.key,
                requestId: payload.requestId,
                text,
              }),
          }),
        });

        if (!(yield* launchStillWanted(threads, payload.key, "begun"))) {
          yield* Activity.make({
            name: "stop-on-hand",
            error: HandFailed,
            execute: hands.stop(payload.key),
          });
        }
      });

    const launchHere = (payload: LocalPayload) =>
      Effect.gen(function* () {
        const workspace = yield* Activity.make({
          name: "prepare-workspace",
          success: LocalWorkspace,
          error: Schema.Union([WorkspaceFailed, ReadOnlyWorktreeRefused]),
          execute: Effect.gen(function* () {
            const now = yield* permissions.current(
              payload.key,
              payload.permissions
            );

            if (readOnlyWorktree(payload, now)) {
              return yield* new ReadOnlyWorktreeRefused({
                threadId: payload.key,
              });
            }

            return yield* workspaces.prepare({
              threadId: payload.key,
              projectId: payload.projectId,
              workspace: payload.workspace,
            });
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
            const recorded = yield* permissions.current(
              payload.key,
              payload.permissions
            );

            yield* harness.open({
              threadId: payload.key,
              projectId: payload.projectId,
              lineage: Option.some(payload.lineage),
              role: threadRoleOf(Option.some(payload.lineage), false),
              origin: payload.origin,
              projectTitle: projectTitleOf(project),
              model: payload.model,
              workspace,
              permissions: recorded,
            });
            yield* permissions.reconcile(payload.key, recorded);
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

    const launchLocal = Effect.fnUntraced(function* (payload: LocalPayload) {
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

      const launch: Started = Option.isSome(target)
        ? launchOnPeer(payload, target.value)
        : launchHere(payload);

      return yield* launch;
    });

    return Effect.fn("StartSubagent.run")(function* (
      payload: StartSubagentPayload
    ) {
      const threadId = payload.key;
      const { workspace } = payload;
      const launch: Started =
        workspace._tag === "HandFolder"
          ? launchOnHand(payload, workspace)
          : launchLocal({ ...payload, workspace });

      return yield* launch.pipe(
        Effect.catchTags({
          WorkspaceFailed: (error) =>
            compensate(threadId, workspaceLaunchFailure(error)),
          HarnessFailed: (error) =>
            compensate(threadId, harnessLaunchFailure(error)),
          HandFailed: (error) => compensate(threadId, handLaunchFailure(error)),
          ReadOnlyWorktreeRefused: () =>
            compensate(threadId, readOnlyWorktreeFailure),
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
