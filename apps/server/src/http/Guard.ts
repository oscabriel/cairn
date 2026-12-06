import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ServerConfig } from "../Config.ts";
import { Identity } from "./Identity.ts";
import { pathnameOf } from "./Request.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const SELF_GUARDED = new Map([
  ["/_cairn/auth", "GET"],
  ["/_cairn/health", "GET"],
]);

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

export const routedPath = (path: string) =>
  decoded(path)
    .replaceAll(/\/{2,}/gu, "/")
    .toLowerCase();

const isApiPath = (path: string) => {
  const routed = routedPath(path);

  return routed === "/api" || routed.startsWith("/api/");
};

const isCrossSiteSubresource = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["sec-fetch-site"] === "cross-site" &&
  !(
    request.headers["sec-fetch-mode"] === "navigate" &&
    request.headers["sec-fetch-dest"] === "document"
  );

const refuse = (status: number, text: string) =>
  HttpServerResponse.text(`${text}\n`, {
    status,
    headers: { "cache-control": "no-store" },
  });

export const isUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

export const Guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const identity = yield* Identity;

    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = pathnameOf(request.url);

        if (SELF_GUARDED.get(path) === request.method) {
          return yield* httpEffect;
        }

        if (request.headers.host !== config.host) {
          return refuse(421, "This server answers only for its own host.");
        }

        if (Option.isNone(identity.viewerOf(request))) {
          return refuse(
            403,
            "Cairn admits only its owner's devices on the tailnet."
          );
        }

        const upgrade = isUpgrade(request);

        if (
          (upgrade || !SAFE_METHODS.has(request.method)) &&
          request.headers.origin !== config.origin
        ) {
          return refuse(403, "Origin refused.");
        }

        const api = isApiPath(path);

        if (api && request.headers["sec-fetch-site"] === "cross-site") {
          return refuse(403, "Cross-site requests to the API are refused.");
        }

        if (isCrossSiteSubresource(request)) {
          return refuse(403, "Cross-site requests are refused.");
        }

        const response = yield* httpEffect;

        return api && response.headers["cache-control"] === undefined
          ? HttpServerResponse.setHeader(response, "cache-control", "no-store")
          : response;
      });
  }),
  { global: true }
);
