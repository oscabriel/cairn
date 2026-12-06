import { Unauthorized } from "@cairn/protocol/Errors";
import {
  CairnRpcs,
  PROTOCOL_QUERY_PARAM,
  PROTOCOL_VERSION,
  Viewer,
  ViewerMiddleware,
} from "@cairn/protocol/Rpc";
import { Context, Duration, Effect, Layer, Option, Ref } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { Shutdown } from "../Shutdown.ts";
import { Health } from "./Health.ts";
import { Identity } from "./Identity.ts";

export const IdentityRecheckInterval = Context.Reference<Duration.Duration>(
  "cairn/server/http/Ws/IdentityRecheckInterval",
  { defaultValue: () => Duration.minutes(1) }
);

const rpcServer = RpcServer.make(CairnRpcs, {
  disableTracing: true,
  disableFatalDefects: true,
});

type SocketServices = Exclude<
  Effect.Services<typeof rpcServer>,
  RpcServer.Protocol | ViewerMiddleware
>;

const incompatible = HttpServerResponse.jsonUnsafe(
  {
    code: "protocol_incompatible",
    message: `Reload the page: this server speaks protocol ${PROTOCOL_VERSION}.`,
    protocol: PROTOCOL_VERSION,
  },
  { status: 426, headers: { "cache-control": "no-store" } }
);

const unavailable = HttpServerResponse.jsonUnsafe(
  {
    code: "unavailable",
    message: "The brain is starting or stopping. Reconnect in a moment.",
  },
  { status: 503, headers: { "cache-control": "no-store", "retry-after": "1" } }
);

const speaksProtocol = (request: HttpServerRequest.HttpServerRequest) =>
  Option.exists(
    HttpServerRequest.toURL(request),
    (url) =>
      url.searchParams.get(PROTOCOL_QUERY_PARAM) === String(PROTOCOL_VERSION)
  );

export const WsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const handlers = yield* Effect.context<SocketServices>();
    const identity = yield* Identity;
    const health = yield* Health;
    const shutdown = yield* Shutdown;

    const socket = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (!speaksProtocol(request)) {
        return incompatible;
      }

      if (!(yield* health.isReady) || (yield* shutdown.isClosing)) {
        return unavailable;
      }

      const viewer = identity.viewerOf(request);

      if (Option.isNone(viewer)) {
        return HttpServerResponse.text("Forbidden.\n", { status: 403 });
      }

      const login = viewer.value;
      const revoked = yield* Ref.make(false);

      const viewerMiddleware = ViewerMiddleware.of((effect) =>
        Effect.gen(function* () {
          if (yield* Ref.get(revoked)) {
            return yield* new Unauthorized({
              message:
                "Unauthorized: this device is no longer admitted. Reload the page to sign in again.",
            });
          }

          return yield* Effect.provideService(effect, Viewer, { login });
        })
      );

      const { protocol, httpEffect } =
        yield* RpcServer.makeProtocolWithHttpEffectWebsocket;

      yield* rpcServer.pipe(
        Effect.provideService(RpcServer.Protocol, protocol),
        Effect.provideService(ViewerMiddleware, viewerMiddleware),
        Effect.provideContext(handlers),
        Effect.forkScoped
      );

      const interval = yield* IdentityRecheckInterval;

      const recheck = identity
        .stillAdmitted(request)
        .pipe(
          Effect.delay(interval),
          Effect.repeat({ while: (admitted) => admitted }),
          Effect.andThen(Ref.set(revoked, true)),
          Effect.andThen(
            Effect.logInfo("socket closed: identity no longer admitted").pipe(
              Effect.annotateLogs({ event: "socket-revoked", login })
            )
          ),
          Effect.as(HttpServerResponse.empty())
        );

      return yield* Effect.raceFirst(httpEffect, recheck);
    }).pipe(
      Effect.provideService(
        RpcSerialization.RpcSerialization,
        RpcSerialization.json
      )
    );

    return HttpRouter.add("GET", "/ws", socket);
  })
);
