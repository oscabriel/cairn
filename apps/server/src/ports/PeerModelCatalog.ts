import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
import { ModelCatalogPort } from "@cairn/domain/Ports";
import type { ModelAvailability } from "@cairn/domain/Ports";
import type { ModelSpec } from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import {
  ProviderRegistry,
  UNAVAILABLE_REASON,
} from "@cairn/harness/providers/ProviderRegistry";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { DomainAccess } from "../model/DomainAccess.ts";
import { PeerLink } from "./PeerLink.ts";
import type { PeerTarget } from "./PeerLink.ts";

export const PEER_MODEL_CHECK_PATH = "/api/peers/models/check";

export const PeerModelCheck = Schema.Struct({
  spec: Schema.String,
  runnable: Schema.Boolean,
});

export type PeerModelCheck = typeof PeerModelCheck.Type;

const decodePeerModelCheck = HttpClientResponse.schemaBodyJson(PeerModelCheck);

export class LocalModels extends Context.Service<
  LocalModels,
  { check(spec: ModelSpec): Effect.Effect<ModelAvailability> }
>()("cairn/server/ports/LocalModels") {
  static readonly layer = Layer.effect(
    LocalModels,
    Effect.gen(function* () {
      const registry = yield* ProviderRegistry;
      const models = yield* HarnessModels;

      const check = Effect.fn("LocalModels.check")(function* (spec: ModelSpec) {
        const listed = yield* registry.check(spec).pipe(Effect.result);

        if (listed._tag === "Success") {
          return { _tag: "Runnable" } satisfies ModelAvailability;
        }

        const resolved = yield* models.modelRef(spec).pipe(Effect.result);

        return resolved._tag === "Success"
          ? ({ _tag: "Runnable" } satisfies ModelAvailability)
          : ({
              _tag: "Unavailable",
              reason: UNAVAILABLE_REASON[listed.failure.reason],
            } satisfies ModelAvailability);
      });

      return LocalModels.of({ check });
    })
  );
}

export const PeerModelCatalogLive = Layer.effect(
  ModelCatalogPort,
  Effect.gen(function* () {
    const local = yield* LocalModels;
    const access = yield* DomainAccess;
    const link = yield* PeerLink;
    const client = yield* HttpClient.HttpClient;

    const delegatingPeers = access
      .run(
        Effect.gen(function* () {
          const view = yield* SettingsView;

          return yield* view.get(BRAIN_KEY);
        })
      )
      .pipe(
        Effect.map(
          Option.match({
            onNone: (): ReadonlyArray<BrainId> => [],
            onSome: (settings): ReadonlyArray<BrainId> =>
              settings.peers.flatMap((line) =>
                line.peer._tag === "Linked" && line.peer.capabilities.delegation
                  ? [line.brainId]
                  : []
              ),
          })
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("could not list peer brains", cause).pipe(
            Effect.as<ReadonlyArray<BrainId>>([])
          )
        )
      );

    const askPeer = (target: PeerTarget, spec: ModelSpec) =>
      client
        .execute(
          HttpClientRequest.get(`${target.baseUrl}${PEER_MODEL_CHECK_PATH}`, {
            urlParams: { spec },
          }).pipe(HttpClientRequest.bearerToken(Redacted.value(target.token)))
        )
        .pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.map(
                  decodePeerModelCheck(response),
                  (answer) => answer.runnable
                )
              : Effect.succeed(false)
          )
        );

    const runsOn = (brainId: BrainId, spec: ModelSpec) =>
      link.target(brainId).pipe(
        Effect.flatMap((target) => askPeer(target, spec)),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "a peer brain could not answer a model check",
            cause
          ).pipe(Effect.annotateLogs({ peer: brainId, spec }), Effect.as(false))
        )
      );

    const check = Effect.fn("PeerModelCatalog.check")(function* (
      spec: ModelSpec
    ) {
      const here = yield* local.check(spec);

      if (here._tag !== "Unavailable") {
        return here;
      }

      for (const brainId of yield* delegatingPeers) {
        if (yield* runsOn(brainId, spec)) {
          return { _tag: "OnPeer", brainId } satisfies ModelAvailability;
        }
      }

      return here;
    });

    return ModelCatalogPort.of({ check });
  })
);
