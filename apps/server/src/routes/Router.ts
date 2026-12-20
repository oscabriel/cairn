import { hostname } from "node:os";

import { Effect, Option } from "effect";
import { Headers, HttpServerResponse } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { localHostName } from "../ops/MdnsAdvertiser.ts";
import { isUploadPath, makeAttachmentRoutes } from "./AttachmentRoutes.ts";
import { makeAuthRoutes } from "./AuthRoutes.ts";
import { makeChangesRoutes } from "./ChangesRoutes.ts";
import { makeCommandRoutes } from "./CommandRoutes.ts";
import { makeDomainRoutes } from "./DomainRoutes.ts";
import { makeExecutorRoutes } from "./ExecutorRoutes.ts";
import { makeFaviconRoutes } from "./FaviconRoutes.ts";
import { makeFileRoutes } from "./FileRoutes.ts";
import { makeFolderRoutes } from "./FolderRoutes.ts";
import {
  hostAllowed,
  hostPolicyOf,
  hostRefused,
  mediaTypeRefused,
  originRefused,
  requestOriginAllowed,
} from "./Guard.ts";
import { makeHandRoutes } from "./HandRoutes.ts";
import {
  contentTypeAllowed,
  firstRoute,
  isUpgrade,
  notFound,
  pathOf,
} from "./Http.ts";
import type { Request, Response, RouteEffect } from "./Http.ts";
import { makePeerRoutes } from "./PeerRoutes.ts";
import { makeProviderRoutes } from "./ProviderRoutes.ts";
import { makePushRoutes } from "./PushRoutes.ts";
import { makeSearchRoutes } from "./SearchRoutes.ts";
import { makeSecretRoutes } from "./SecretRoutes.ts";
import {
  HEALTH_PATH,
  isReserved,
  makeHealthRoute,
  makeStaticRoutes,
} from "./StaticRoutes.ts";
import { makeTerminalRoutes } from "./TerminalRoutes.ts";
import { makeTranscriptRoutes } from "./TranscriptRoutes.ts";

export const CORS_ALLOWED_METHODS = "GET, POST, DELETE, OPTIONS";

export const CORS_DEFAULT_HEADERS = "authorization, content-type, dpop";

export const CORS_MAX_AGE_SECONDS = "600";

export const CROSS_ORIGIN_READABLE: ReadonlyArray<string> = [
  "GET /api/auth/descriptor",
  `GET ${HEALTH_PATH}`,
];

export const DISCOVERY_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
};

export const isCrossOriginReadable = (request: Request, path: string) =>
  CROSS_ORIGIN_READABLE.includes(`${request.method} ${path}`);

export const corsHeadersFor = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-expose-headers": "Date",
  vary: "origin",
});

export const preflightOf = (request: Request, origin: string): Response =>
  HttpServerResponse.empty({
    status: 204,
    headers: {
      ...corsHeadersFor(origin),
      "access-control-allow-methods": CORS_ALLOWED_METHODS,
      "access-control-allow-headers": Option.getOrElse(
        Headers.get(request.headers, "access-control-request-headers"),
        () => CORS_DEFAULT_HEADERS
      ),
      "access-control-max-age": CORS_MAX_AGE_SECONDS,
    },
  });

export const makeRouter = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const config = yield* BrainConfig;
  const hosts = hostPolicyOf({
    listenHost: config.listenHost,
    publicUrl: config.publicUrl,
    allowedOrigins: config.allowedOrigins,
    machineNames: [hostname(), localHostName()],
  });
  const routes = firstRoute([
    yield* makeHealthRoute,
    yield* makeAuthRoutes(hosts),
    yield* makeDomainRoutes,
    yield* makeProviderRoutes,
    yield* makeExecutorRoutes,
    yield* makeFolderRoutes,
    yield* makeCommandRoutes,
    yield* makeFaviconRoutes,
    yield* makePeerRoutes,
    yield* makeHandRoutes,
    yield* makePushRoutes,
    yield* makeTranscriptRoutes,
    yield* makeSearchRoutes,
    yield* makeTerminalRoutes,
    yield* makeSecretRoutes,
    yield* makeFileRoutes,
    yield* makeChangesRoutes,
    ...(yield* makeAttachmentRoutes),
    yield* makeStaticRoutes,
  ]);

  return (incoming: Request): RouteEffect => {
    const request = gate.stripForged(incoming);
    const path = pathOf(request);

    if (path !== HEALTH_PATH && !hostAllowed(hosts, request)) {
      return Effect.succeed(hostRefused());
    }

    const requestOrigin = Headers.get(request.headers, "origin");

    if (Option.isSome(requestOrigin) && request.method === "OPTIONS") {
      return Effect.succeed(preflightOf(request, requestOrigin.value));
    }

    if (
      (isReserved(path) || isUpgrade(request)) &&
      !isCrossOriginReadable(request, path) &&
      !requestOriginAllowed(gate, request)
    ) {
      return Effect.succeed(
        HttpServerResponse.setHeaders(originRefused(), DISCOVERY_CORS_HEADERS)
      );
    }

    if (
      isReserved(path) &&
      !isUploadPath(path) &&
      !contentTypeAllowed(request)
    ) {
      return Effect.succeed(mediaTypeRefused());
    }

    const origin = Option.filter(requestOrigin, (value) =>
      gate.corsAllows(value)
    );

    const response = Option.getOrElse(routes(request, path), () =>
      Effect.succeed(notFound())
    );

    if (isCrossOriginReadable(request, path)) {
      return Effect.map(response, (sent) =>
        HttpServerResponse.setHeaders(sent, DISCOVERY_CORS_HEADERS)
      );
    }

    return Option.match(origin, {
      onNone: () => response,
      onSome: (allowed) =>
        Effect.map(response, (sent) =>
          HttpServerResponse.setHeaders(sent, corsHeadersFor(allowed))
        ),
    });
  };
});
