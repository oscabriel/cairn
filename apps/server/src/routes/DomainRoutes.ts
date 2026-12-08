import type { Actor } from "@cairn/domain/Auth";
import { CairnApi } from "@cairn/domain/CairnApi";
import { Effect, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { requestOriginAllowed } from "./Guard.ts";
import {
  isUpgrade,
  queryOf,
  refuse,
  unauthenticated,
  withoutQuery,
} from "./Http.ts";
import type { Request, Route } from "./Http.ts";

export const DOMAIN_PATH = "/api/domain";

export const isDomainPath = (path: string): boolean =>
  path === DOMAIN_PATH || path.startsWith(`${DOMAIN_PATH}/`);

export const makeDomainRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const api = yield* CairnApi;

  const forward = (request: Request) =>
    api.fetch.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      Effect.catchCause((cause) =>
        Effect.logWarning("the domain handler failed", cause).pipe(
          Effect.as(refuse(500, "domain_failed"))
        )
      )
    );

  const socketActor = (request: Request) =>
    Option.match(queryOf(request, "ticket"), {
      onNone: () => gate.authenticate(request),
      onSome: (ticket) => gate.redeemWsTicket(ticket),
    });

  const upgrade = (request: Request) =>
    Effect.gen(function* () {
      if (!requestOriginAllowed(gate, request)) {
        return refuse(
          403,
          "origin_refused",
          "This origin may not open a socket here."
        );
      }

      const actor = yield* socketActor(request);

      if (Option.isNone(actor)) {
        return refuse(
          401,
          "ticket_refused",
          "Ask /api/auth/ws-ticket for a fresh ticket."
        );
      }

      const admitted = gate.admit(
        request,
        actor.value,
        withoutQuery(request, "ticket")
      );

      return yield* forward(admitted).pipe(
        Effect.raceFirst(
          gate
            .awaitRevoked(actor.value)
            .pipe(Effect.as(HttpServerResponse.empty({ status: 101 })))
        ),
        Effect.interruptible
      );
    });

  const plain = (request: Request) =>
    Effect.gen(function* () {
      const actor: Option.Option<Actor> = yield* gate.authenticate(request);

      if (Option.isNone(actor)) {
        return unauthenticated();
      }

      return yield* forward(gate.admit(request, actor.value));
    });

  const handle: Route = (request, path) =>
    isDomainPath(path)
      ? Option.some(isUpgrade(request) ? upgrade(request) : plain(request))
      : Option.none();

  return handle;
});
