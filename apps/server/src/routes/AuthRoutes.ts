import { BrainId } from "@cairn/domain/Ids";
import { Effect, Option, Schema } from "effect";

import {
  AuthGate,
  isDirectLoopback,
  PAIRING_CODE_TTL_MILLIS,
  PairRequest,
} from "../auth/AuthGate.ts";
import type { PairResult } from "../auth/AuthGate.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { hostAllowed, requestOriginAllowed } from "./Guard.ts";
import type { HostPolicy } from "./Guard.ts";
import {
  encodeActor,
  firstRoute,
  forbidden,
  json,
  readBody,
  refuse,
  route,
  unauthenticated,
} from "./Http.ts";
import type { Request, Route } from "./Http.ts";

export const PairingCodeRequest = Schema.Struct({
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  ttlSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 3600 }))
  ),
});

export const WhoAmI = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  actor: Schema.Unknown,
});

export const SESSION_PATH = "/api/auth/session";

const pairedBody = (result: PairResult) =>
  result._tag === "Device"
    ? {
        deviceId: result.deviceId,
        token: result.token,
        brainId: result.brainId,
        name: result.name,
        binding: result.binding,
        access: result.access,
      }
    : { brainId: result.brainId, name: result.name, peer: true };

export const makeAuthRoutes = Effect.fnUntraced(function* (hosts: HostPolicy) {
  const gate = yield* AuthGate;
  const config = yield* BrainConfig;

  const descriptor = route("GET", "/api/auth/descriptor", () =>
    Effect.succeed(json(gate.descriptor))
  );

  const pair = route("POST", "/api/auth/pair", (request: Request) =>
    Effect.gen(function* () {
      const body = yield* readBody(request, PairRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          "Send { code, label } with an optional platform."
        );
      }

      return yield* gate.pairWithProof(body.value, request).pipe(
        Effect.map((result) => json(pairedBody(result))),
        Effect.catchTag("PairingRefused", (refused) =>
          Effect.succeed(
            refuse(
              refused.reason === "commit_failed" ? 500 : 401,
              refused.reason,
              refused.message
            )
          )
        )
      );
    })
  );

  const pairingCode = route("POST", "/api/auth/pairing-code", (request) =>
    Effect.gen(function* () {
      const actor = yield* gate.authenticate(request);
      const allowed =
        Option.exists(actor, (found) => found._tag === "Device") ||
        (isDirectLoopback(request) &&
          hostAllowed(hosts, request) &&
          requestOriginAllowed(gate, request));

      if (!allowed) {
        return Option.isSome(actor)
          ? forbidden(
              "Only a paired device or this machine can issue pairing codes."
            )
          : unauthenticated();
      }

      const body = yield* readBody(request, PairingCodeRequest);
      const options = Option.getOrElse(
        body,
        (): typeof PairingCodeRequest.Type => ({})
      );
      const issued = yield* gate.issuePairingCode({
        ttlMillis:
          options.ttlSeconds === undefined
            ? PAIRING_CODE_TTL_MILLIS
            : options.ttlSeconds * 1000,
        ...(options.label === undefined ? {} : { label: options.label }),
      });

      return json(issued);
    })
  );

  const session = route("POST", SESSION_PATH, (request) =>
    gate.openSession(request).pipe(
      Effect.map((issued) => json(issued)),
      Effect.catchTag("SessionRefused", (refused) =>
        Effect.succeed(
          refuse(
            refused.reason === "commit_failed" ? 500 : 401,
            refused.reason,
            refused.message
          )
        )
      )
    )
  );

  const wsTicket = route("POST", "/api/auth/ws-ticket", (request) =>
    Effect.gen(function* () {
      const actor = yield* gate.authenticate(request);

      return Option.isNone(actor)
        ? unauthenticated()
        : json(yield* gate.issueWsTicket(actor.value));
    })
  );

  const whoami = route("GET", "/api/auth/whoami", (request) =>
    Effect.gen(function* () {
      const actor = yield* gate.authenticate(request);

      return Option.isNone(actor)
        ? unauthenticated()
        : json({
            brainId: config.brainId,
            name: config.name,
            actor: encodeActor(actor.value),
          });
    })
  );

  return firstRoute([
    descriptor,
    pair,
    pairingCode,
    session,
    wsTicket,
    whoami,
  ]) satisfies Route;
});
