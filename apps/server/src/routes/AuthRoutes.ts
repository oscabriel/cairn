import {
  AuthDescriptor,
  IssuedCode,
  IssuedSession,
  IssuedTicket,
  PairRequest,
  PairedDevice,
  PairedPeer,
  PairingCodeRequest,
  SESSION_PATH,
  WhoAmI,
} from "@cairn/domain/wire/Access";
import { Effect, Option, Schema } from "effect";

import {
  AuthGate,
  isDirectLoopback,
  PAIRING_CODE_TTL_MILLIS,
} from "../auth/AuthGate.ts";
import type { PairResult } from "../auth/AuthGate.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { hostAllowed, requestOriginAllowed } from "./Guard.ts";
import type { HostPolicy } from "./Guard.ts";
import {
  firstRoute,
  forbidden,
  json,
  readBody,
  refuse,
  route,
  unauthenticated,
} from "./Http.ts";
import type { Request, Route } from "./Http.ts";

const encodeDescriptor = Schema.encodeSync(AuthDescriptor);

const encodePairedDevice = Schema.encodeSync(PairedDevice);

const encodePairedPeer = Schema.encodeSync(PairedPeer);

const encodeIssuedCode = Schema.encodeSync(IssuedCode);

const encodeIssuedSession = Schema.encodeSync(IssuedSession);

const encodeIssuedTicket = Schema.encodeSync(IssuedTicket);

const encodeWhoAmI = Schema.encodeSync(WhoAmI);

const pairedBody = (result: PairResult) =>
  result._tag === "Device"
    ? encodePairedDevice(result)
    : encodePairedPeer(result);

export const makeAuthRoutes = Effect.fnUntraced(function* (hosts: HostPolicy) {
  const gate = yield* AuthGate;
  const config = yield* BrainConfig;

  const descriptor = route("GET", "/api/auth/descriptor", () =>
    Effect.succeed(json(encodeDescriptor(gate.descriptor)))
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
      const options = Option.getOrElse(body, (): PairingCodeRequest => ({}));
      const issued = yield* gate.issuePairingCode({
        ttlMillis:
          options.ttlSeconds === undefined
            ? PAIRING_CODE_TTL_MILLIS
            : options.ttlSeconds * 1000,
        ...(options.label === undefined ? {} : { label: options.label }),
      });

      return json(encodeIssuedCode(issued));
    })
  );

  const session = route("POST", SESSION_PATH, (request) =>
    gate.openSession(request).pipe(
      Effect.map((issued) => json(encodeIssuedSession(issued))),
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
        : json(encodeIssuedTicket(yield* gate.issueWsTicket(actor.value)));
    })
  );

  const whoami = route("GET", "/api/auth/whoami", (request) =>
    Effect.gen(function* () {
      const actor = yield* gate.authenticate(request);

      return Option.isNone(actor)
        ? unauthenticated()
        : json(
            encodeWhoAmI({
              brainId: config.brainId,
              name: config.name,
              actor: actor.value,
            })
          );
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
