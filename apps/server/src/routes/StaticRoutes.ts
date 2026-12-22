import path from "node:path";

import { BrainHealth } from "@cairn/domain/wire/Access";
import { Clock, Effect, FileSystem, Option, Schema } from "effect";
import { Headers, HttpServerResponse } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { json, notFound, NO_STORE } from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";

export const HEALTH_PATH = "/health";

export const WEB_BUILD_FILE = "cairn-build.json";

const WebBuild = Schema.Struct({
  build: Schema.String.check(Schema.isNonEmpty()),
});

const encodeHealth = Schema.encodeSync(BrainHealth);

const decodeWebBuild = Schema.decodeOption(Schema.fromJsonString(WebBuild));

export const RESERVED_PREFIXES: ReadonlyArray<string> = [
  "/api",
  "/ws",
  "/_cairn",
];

export const IMMUTABLE = "private, max-age=31536000, immutable";

export const BRAIN_CONNECT_SOURCES: ReadonlyArray<string> = [
  "'self'",
  "http:",
  "https:",
  "ws:",
  "wss:",
];

export const CONTENT_SECURITY_POLICY: string = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  ["connect-src", ...BRAIN_CONNECT_SOURCES].join(" "),
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "media-src 'none'",
  "object-src 'none'",
  ["frame-src", "'self'", "http:", "https:"].join(" "),
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const STATIC_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
};

export const isReserved = (pathname: string): boolean =>
  RESERVED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

export const containedPath = (
  root: string,
  pathname: string
): Option.Option<string> => {
  if (pathname.includes("\0")) {
    return Option.none();
  }

  const base = path.resolve(root);
  const resolved = path.resolve(base, `.${path.posix.normalize(pathname)}`);

  return resolved === base || resolved.startsWith(`${base}${path.sep}`)
    ? Option.some(resolved)
    : Option.none();
};

const acceptsHtml = (request: Request): boolean =>
  Option.exists(Headers.get(request.headers, "accept"), (accept) =>
    accept.toLowerCase().includes("text/html")
  );

export const webBuildOf = Effect.fn("StaticRoutes.webBuildOf")(function* (
  webRoot: Option.Option<string>
) {
  if (Option.isNone(webRoot)) {
    return Option.none<string>();
  }

  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(path.join(webRoot.value, WEB_BUILD_FILE))
    .pipe(Effect.option);

  return Option.map(Option.flatMap(text, decodeWebBuild), (file) => file.build);
});

export const makeHealthRoute = Effect.gen(function* () {
  const config = yield* BrainConfig;
  const gate = yield* AuthGate;
  const fs = yield* FileSystem.FileSystem;

  const answer = Effect.gen(function* () {
    const build = yield* webBuildOf(config.webRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, fs)
    );

    return json(
      encodeHealth({
        ok: true,
        brainId: config.brainId,
        name: config.name,
        version: config.version,
        protocolVersion: gate.descriptor.protocolVersion,
        build,
        time: Option.some(yield* Clock.currentTimeMillis),
      })
    );
  });

  const handle: Route = (request, pathname) =>
    pathname === HEALTH_PATH && request.method === "GET"
      ? Option.some(answer)
      : Option.none();

  return handle;
});

export const makeStaticRoutes = Effect.gen(function* () {
  const config = yield* BrainConfig;
  const fs = yield* FileSystem.FileSystem;
  const securityHeaders = STATIC_SECURITY_HEADERS;

  const isFile = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false)
    );

  const sendFile = (file: string, cacheControl: string): RouteEffect =>
    HttpServerResponse.file(file, {
      headers: { "cache-control": cacheControl },
    }).pipe(
      Effect.map((response) =>
        HttpServerResponse.setHeaders(response, securityHeaders)
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("could not serve a static file", cause).pipe(
          Effect.as(notFound())
        )
      )
    );

  const serve = (
    root: string,
    request: Request,
    pathname: string
  ): RouteEffect =>
    Effect.gen(function* () {
      const index = path.join(root, "index.html");

      if (pathname === "/" || pathname === "/index.html") {
        return yield* sendFile(index, "no-cache");
      }

      const file = containedPath(root, pathname);

      if (Option.isSome(file) && (yield* isFile(file.value))) {
        return yield* sendFile(
          file.value,
          pathname.startsWith("/assets/") ? IMMUTABLE : "no-cache"
        );
      }

      return path.extname(pathname) === "" && acceptsHtml(request)
        ? yield* sendFile(index, "no-cache")
        : notFound();
    });

  const handle: Route = (request, pathname) => {
    if (isReserved(pathname)) {
      return Option.some(
        Effect.succeed(HttpServerResponse.setHeaders(notFound(), NO_STORE))
      );
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return Option.none();
    }

    return Option.some(
      Option.match(config.webRoot, {
        onNone: () => Effect.succeed(notFound()),
        onSome: (root) => serve(root, request, pathname),
      })
    );
  };

  return handle;
});
