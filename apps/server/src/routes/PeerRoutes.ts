import { LinkPeerBrain, PeerBrain } from "@cairn/domain/aggregates/PeerBrain";
import { RecordRunState, Thread } from "@cairn/domain/aggregates/Thread";
import { PeerSettlement } from "@cairn/domain/Ports";
import { HttpUrl, ModelSpec, Title } from "@cairn/domain/Types";
import { UNPRICED_RECEIPT } from "@cairn/harness/pi/RunSettlement";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import { DateTime, Effect, Option, Redacted, Result, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

import { PEER_CAPABILITIES, AuthGate } from "../auth/AuthGate.ts";
import { secretOf, TOKEN_SECRET_BYTES } from "../auth/Tokens.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import {
  PeerPlacements,
  PEER_SETTLE_PATH,
} from "../ports/PeerDelegationPortLive.ts";
import { PeerLink, postJson, probePeer, trimBase } from "../ports/PeerLink.ts";
import {
  LocalModels,
  PEER_MODEL_CHECK_PATH,
} from "../ports/PeerModelCatalog.ts";
import type { PeerModelCheck } from "../ports/PeerModelCatalog.ts";
import { actorOf } from "./Guard.ts";
import {
  firstRoute,
  forbidden,
  json,
  queryOf,
  readBody,
  refuse,
  route,
} from "./Http.ts";
import type { Route } from "./Http.ts";

export const PeerLinkRequest = Schema.Struct({
  baseUrl: HttpUrl,
  pairingCode: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  token: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(256))
  ),
});

const decodeTitle = Schema.decodeUnknownOption(Title);

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

export const makePeerRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const config = yield* BrainConfig;
  const vault = yield* CredentialVault;
  const access = yield* DomainAccess;
  const link = yield* PeerLink;
  const placements = yield* PeerPlacements;
  const random = yield* SecureRandom.SecureRandom;
  const localModels = yield* LocalModels;

  const linkPeer = route("POST", "/api/peers/link", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, PeerLinkRequest);

      if (
        Option.isNone(body) ||
        (body.value.pairingCode === undefined) ===
          (body.value.token === undefined)
      ) {
        return refuse(
          400,
          "bad_request",
          "Send { baseUrl } with exactly one of pairingCode or token."
        );
      }

      const { baseUrl, pairingCode, token } = body.value;
      const secret =
        token ?? secretOf(yield* random.randomBytes(TOKEN_SECRET_BYTES));
      const probed = yield* probePeer(
        baseUrl,
        token === undefined ? Option.none() : Option.some(link.tokenFor(token))
      );
      const { descriptor } = probed;

      if (descriptor.brainId === config.brainId) {
        return refuse(400, "self_link", "That URL is this brain.");
      }

      if (
        Option.isSome(probed.actor) &&
        probed.actor.value.actor.brainId !== config.brainId
      ) {
        return refuse(
          401,
          "token_refused",
          "The peer did not accept that token as this brain."
        );
      }

      if (pairingCode !== undefined) {
        if (Option.isNone(config.publicUrl)) {
          return refuse(
            409,
            "public_url_required",
            "Set CAIRN_PUBLIC_URL so the peer can call this brain back."
          );
        }

        yield* postJson(
          `${trimBase(baseUrl)}/api/auth/pair`,
          {
            code: pairingCode,
            label: config.name,
            peer: {
              brainId: config.brainId,
              name: config.name,
              baseUrl: config.publicUrl.value,
              secret,
            },
          },
          Option.none(),
          "pairing with the peer"
        );
      }

      yield* access.run(
        Effect.gen(function* () {
          const peers = yield* PeerBrain;

          yield* peers
            .send(
              new LinkPeerBrain({
                brainId: descriptor.brainId,
                selfBrainId: config.brainId,
                name: Option.getOrElse(decodeTitle(descriptor.name), () =>
                  Title.make("Peer")
                ),
                baseUrl,
                capabilities: PEER_CAPABILITIES,
                handshake: "ok",
              })
            )
            .pipe(
              Effect.catchTag("PeerExists", () =>
                Effect.logInfo("peer already linked; rotating its secret")
              )
            );
        })
      );
      yield* vault.setPeer(descriptor.brainId, {
        bearerToken: Redacted.make(secret),
      });

      return json({ brainId: descriptor.brainId, name: descriptor.name });
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.catchTag("PeerLinkError", (failure) =>
        Effect.succeed(refuse(502, failure.reason, failure.message))
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("linking a peer failed", cause).pipe(
          Effect.as(refuse(500, "peer_link_failed"))
        )
      )
    )
  );

  const settle = route("POST", PEER_SETTLE_PATH, (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const peer = actor.success;

      if (peer._tag !== "PeerBrain") {
        return forbidden("Only a linked peer brain settles delegated threads.");
      }

      const body = yield* readBody(request, PeerSettlement);

      if (Option.isNone(body)) {
        return refuse(400, "bad_request", "Send a peer settlement.");
      }

      const settlement = body.value;
      const { note } = settlement.delivery;

      if (settlement.brainId !== config.brainId || note._tag !== "Settlement") {
        return refuse(
          400,
          "wrong_brain",
          "This settlement is not for this brain."
        );
      }

      const placed = yield* placements.placementOf(note.childThreadId);

      if (!Option.exists(placed, (brainId) => brainId === peer.brainId)) {
        return forbidden("That thread was not delegated to this peer.");
      }

      yield* placements.recordRemoteCheck(
        note.childThreadId,
        note.runId,
        note.check
      );

      const now = yield* DateTime.now;

      yield* access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;

          yield* threads.send(
            new RecordRunState({
              threadId: note.childThreadId,
              runId: note.runId,
              report: {
                _tag: "Settled",
                at: now,
                outcome: note.outcome,
                errorClass: note.errorClass,
                receipt: UNPRICED_RECEIPT,
                continuedBy: Option.none(),
              },
            }),
            { commandId: `peer-settle:${note.childThreadId}:${note.runId}` }
          );
        })
      );

      return json({ settled: true });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("a peer settlement failed", cause).pipe(
          Effect.as(refuse(500, "settle_failed"))
        )
      )
    )
  );

  const modelCheck = route("GET", PEER_MODEL_CHECK_PATH, (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const spec = Option.flatMap(queryOf(request, "spec"), decodeModelSpec);

      if (Option.isNone(spec)) {
        return refuse(400, "bad_request", "Send ?spec=provider/model.");
      }

      const availability = yield* localModels.check(spec.value);

      return json({
        spec: spec.value,
        runnable: availability._tag === "Runnable",
      } satisfies PeerModelCheck);
    })
  );

  return firstRoute([linkPeer, settle, modelCheck]) satisfies Route;
});
