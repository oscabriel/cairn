import { CairnApi } from "@cairn/domain/CairnApi";
import type { RunId } from "@cairn/domain/Ids";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  PeerDelegationFailed,
  PeerDelegationPort,
  PeerSettlement,
} from "@cairn/domain/Ports";
import type {
  DoneWhenCheck,
  InteractionChoice,
  PeerLaunch,
  PermissionsChoice,
} from "@cairn/domain/Ports";
import type { SubagentStopPolicy } from "@cairn/domain/Types";
import {
  Cause,
  Context,
  Effect,
  FileSystem,
  Latch,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
} from "effect";

import { BrainConfig } from "../config/BrainConfig.ts";
import { DOMAIN_PATH, httpWithBearer, PeerLink, postJson } from "./PeerLink.ts";
import type { PeerLinkError, PeerTarget } from "./PeerLink.ts";

export const PEER_SETTLE_PATH = "/api/peers/settle";

const Placements = Schema.Record(ThreadId, BrainId);

const PlacementsJson = Schema.fromJsonString(Placements);

const decodePlacements = Schema.decodeEffect(PlacementsJson);

const encodePlacements = Schema.encodeEffect(PlacementsJson);

const encodeSettlement = Schema.encodeEffect(PeerSettlement);

const remoteKey = (threadId: ThreadId, runId: RunId) => `${threadId}:${runId}`;

export class PlacementWriteFailed extends Schema.TaggedError<PlacementWriteFailed>()(
  "PlacementWriteFailed",
  { message: Schema.String, threadId: ThreadId }
) {}

export class PeerPlacements extends Context.Service<
  PeerPlacements,
  {
    placementOf(threadId: ThreadId): Effect.Effect<Option.Option<BrainId>>;
    place(
      threadId: ThreadId,
      brainId: BrainId
    ): Effect.Effect<void, PlacementWriteFailed>;
    recordRemoteCheck(
      threadId: ThreadId,
      runId: RunId,
      check: Option.Option<DoneWhenCheck>
    ): Effect.Effect<void>;
    remoteCheck(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<Option.Option<Option.Option<DoneWhenCheck>>>;
  }
>()("cairn/server/ports/PeerPlacements") {
  static readonly layer = Layer.effect(
    PeerPlacements,
    Effect.gen(function* () {
      const config = yield* BrainConfig;
      const fs = yield* FileSystem.FileSystem;
      const file = config.paths.placements;
      const loaded = (yield* fs
        .exists(file)
        .pipe(Effect.orElseSucceed(() => false)))
        ? yield* fs.readFileString(file).pipe(
            Effect.flatMap(decodePlacements),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "could not read peer placements; starting empty",
                cause
              ).pipe(Effect.as({}))
            )
          )
        : {};
      const placements =
        yield* Ref.make<Readonly<Record<string, BrainId>>>(loaded);
      const checks = yield* Ref.make<
        ReadonlyMap<string, Option.Option<DoneWhenCheck>>
      >(new Map());

      const place = Effect.fn("PeerPlacements.place")(function* (
        threadId: ThreadId,
        brainId: BrainId
      ) {
        const next = yield* Ref.updateAndGet(placements, (current) => ({
          ...current,
          [threadId]: brainId,
        }));
        const staged = `${file}.next`;
        const failed = (cause: unknown) =>
          new PlacementWriteFailed({
            message: `Could not record that ${threadId} runs on ${brainId}: ${String(cause)}.`,
            threadId,
          });
        const text = yield* encodePlacements(next).pipe(
          Effect.mapError(failed)
        );

        yield* fs
          .writeFileString(staged, text, { mode: 0o600 })
          .pipe(Effect.mapError(failed));
        yield* fs.rename(staged, file).pipe(Effect.mapError(failed));
      });

      return PeerPlacements.of({
        placementOf: (threadId) =>
          Effect.map(Ref.get(placements), (current) =>
            Option.fromUndefinedOr(current[threadId])
          ),
        place,
        recordRemoteCheck: (threadId, runId, check) =>
          Ref.update(
            checks,
            (current) =>
              new Map([...current, [remoteKey(threadId, runId), check]])
          ),
        remoteCheck: (threadId, runId) =>
          Effect.map(Ref.get(checks), (current) =>
            Option.fromUndefinedOr(current.get(remoteKey(threadId, runId)))
          ),
      });
    })
  );
}

const failedOn =
  (
    brainId: Option.Option<BrainId>,
    threadId: ThreadId,
    operation: PeerDelegationFailed["operation"]
  ) =>
  (retryable: boolean) =>
    new PeerDelegationFailed({ brainId, threadId, operation, retryable });

const fromLink =
  (
    brainId: BrainId,
    threadId: ThreadId,
    operation: PeerDelegationFailed["operation"]
  ) =>
  (error: PeerLinkError) =>
    failedOn(Option.some(brainId), threadId, operation)(error.retryable);

const peerMayTakeItLater = (cause: Cause.Cause<unknown>): boolean =>
  Option.exists(Cause.findErrorOption(cause), (failure) =>
    Predicate.isTagged(failure, "RpcClientError")
  );

const withPeerApi = <A, E>(
  target: PeerTarget,
  use: (
    api: Effect.Success<ReturnType<typeof CairnApi.clientHttp>>
  ) => Effect.Effect<A, E>
) =>
  CairnApi.clientHttp(`${target.baseUrl}${DOMAIN_PATH}`).pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(httpWithBearer(target.token))
  );

export const PeerDelegationPortLive = Layer.effect(
  PeerDelegationPort,
  Effect.gen(function* () {
    const link = yield* PeerLink;
    const placements = yield* PeerPlacements;

    const launching = yield* Ref.make<ReadonlyMap<ThreadId, Latch.Latch>>(
      new Map()
    );

    const placementOf = (threadId: ThreadId) =>
      placements.placementOf(threadId);

    const delegate = Effect.fn("PeerDelegationPort.delegate")(function* (
      request: PeerLaunch
    ) {
      const failed = failedOn(
        Option.some(request.brainId),
        request.threadId,
        "launch"
      );
      const target = yield* link
        .target(request.brainId)
        .pipe(
          Effect.mapError(fromLink(request.brainId, request.threadId, "launch"))
        );

      yield* placements
        .place(request.threadId, request.brainId)
        .pipe(Effect.mapError(() => failed(true)));

      yield* withPeerApi(target, (api) =>
        api
          .RequestLaunch(
            {
              threadId: request.threadId,
              projectId: request.projectId,
              lineage: Option.some(request.lineage),
              launch: {
                title: request.title,
                model: request.model,
                workspace: request.workspace,
                modeCeiling: request.permissions.mode,
                permissions: request.permissions,
                budget: request.budget,
              },
              initialPrompt: request.initialPrompt,
              doneWhen: request.doneWhen,
              forkFrom: Option.none(),
            },
            { commandId: request.requestId }
          )
          .pipe(
            Effect.asVoid,
            Effect.catchTag("ThreadExists", () =>
              Effect.logInfo("peer already holds the delegated thread")
            )
          )
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("peer launch failed", cause).pipe(
            Effect.andThen(Effect.fail(failed(true)))
          )
        )
      );
    });

    const launch = Effect.fn("PeerDelegationPort.launch")(function* (
      request: PeerLaunch
    ) {
      return yield* Effect.acquireUseRelease(
        Latch.make(false).pipe(
          Effect.tap((settled) =>
            Ref.update(
              launching,
              (current) => new Map([...current, [request.threadId, settled]])
            )
          )
        ),
        () => delegate(request),
        (settled) =>
          Ref.update(
            launching,
            (current) =>
              new Map(
                [...current].filter(
                  ([threadId, found]) =>
                    threadId !== request.threadId || found !== settled
                )
              )
          ).pipe(Effect.andThen(settled.open))
      );
    });

    const launchSettled = Effect.fn("PeerDelegationPort.launchSettled")(
      function* (threadId: ThreadId) {
        const inFlight = (yield* Ref.get(launching)).get(threadId);

        if (inFlight !== undefined) {
          yield* inFlight.await;
        }
      }
    );

    const stop = Effect.fn("PeerDelegationPort.stop")(function* (
      brainId: BrainId,
      threadId: ThreadId,
      subagents: SubagentStopPolicy
    ) {
      const target = yield* link
        .target(brainId)
        .pipe(Effect.mapError(fromLink(brainId, threadId, "stop")));

      yield* withPeerApi(target, (api) =>
        Effect.asVoid(api.RequestStop({ threadId, subagents }))
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("peer stop failed", cause).pipe(
            Effect.andThen(
              Effect.fail(
                failedOn(Option.some(brainId), threadId, "stop")(true)
              )
            )
          )
        )
      );
    });

    const setInteractionMode = Effect.fn(
      "PeerDelegationPort.setInteractionMode"
    )(function* (brainId: BrainId, choice: InteractionChoice) {
      const target = yield* link
        .target(brainId)
        .pipe(
          Effect.mapError(fromLink(brainId, choice.threadId, "interaction"))
        );

      yield* withPeerApi(target, (api) =>
        Effect.asVoid(api.SetInteractionMode(choice))
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("peer interaction mode change failed", cause).pipe(
            Effect.andThen(
              Effect.fail(
                failedOn(
                  Option.some(brainId),
                  choice.threadId,
                  "interaction"
                )(true)
              )
            )
          )
        )
      );
    });

    const setPermissions = Effect.fn("PeerDelegationPort.setPermissions")(
      function* (brainId: BrainId, choice: PermissionsChoice) {
        yield* launchSettled(choice.threadId);

        const target = yield* link
          .target(brainId)
          .pipe(
            Effect.mapError(fromLink(brainId, choice.threadId, "permissions"))
          );

        yield* withPeerApi(target, (api) =>
          Effect.asVoid(api.SetPermissions(choice))
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("peer permissions change failed", cause).pipe(
              Effect.andThen(
                Effect.fail(
                  failedOn(
                    Option.some(brainId),
                    choice.threadId,
                    "permissions"
                  )(peerMayTakeItLater(cause))
                )
              )
            )
          )
        );
      }
    );

    const settle = Effect.fn("PeerDelegationPort.settle")(function* (
      settlement: PeerSettlement
    ) {
      const childThreadId =
        settlement.delivery.note._tag === "Settlement"
          ? settlement.delivery.note.childThreadId
          : settlement.parentThreadId;
      const target = yield* link
        .target(settlement.brainId)
        .pipe(
          Effect.mapError(fromLink(settlement.brainId, childThreadId, "settle"))
        );
      const body = yield* encodeSettlement(settlement).pipe(
        Effect.mapError(() =>
          failedOn(
            Option.some(settlement.brainId),
            childThreadId,
            "settle"
          )(false)
        )
      );

      yield* postJson(
        `${target.baseUrl}${PEER_SETTLE_PATH}`,
        body,
        Option.some(target.token),
        "settling a delegated thread"
      ).pipe(
        Effect.provide(httpWithBearer(target.token)),
        Effect.mapError(fromLink(settlement.brainId, childThreadId, "settle"))
      );
    });

    return PeerDelegationPort.of({
      placementOf,
      launch,
      stop,
      setInteractionMode,
      setPermissions,
      settle,
    });
  })
);
