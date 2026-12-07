import path from "node:path";

import { Context, Effect, FileSystem, Layer, Option } from "effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";

import { ServerConfig } from "../Config.ts";
import { routedPath } from "./Guard.ts";
import { pathnameOf } from "./Request.ts";

export class BootJson extends Context.Service<
  BootJson,
  {
    readonly render: Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/http/Static/BootJson") {
  static readonly layerNone = Layer.succeed(
    BootJson,
    BootJson.of({ render: Effect.succeedNone })
  );
}

export const BOOT_JSON_ELEMENT_ID = "cairn-boot";

export const contentSecurityPolicy = (origin: string) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self' ${origin.replace(/^http/u, "ws")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

const IMMUTABLE = "private, max-age=31536000, immutable";

const RESERVED_PREFIXES = ["/api", "/ws", "/_cairn", "/oauth"];

const reservedPrefixOf = (pathname: string) => {
  const routed = routedPath(pathname);

  return Option.fromNullishOr(
    RESERVED_PREFIXES.find(
      (prefix) => routed === prefix || routed.startsWith(`${prefix}/`)
    )
  );
};

const acceptsHtml = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.accept?.toLowerCase().includes("text/html") === true;

const apiNotFound = HttpServerResponse.jsonUnsafe(
  {
    code: "not_found",
    message: "No such API route. Check the path; nothing ran.",
  },
  { status: 404, headers: { "cache-control": "no-store" } }
);

const notFound = HttpServerResponse.text("Not found.\n", { status: 404 });

const LINE_SEPARATOR = String.fromCodePoint(0x20_28);

const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x20_29);

const escapeForScript = (json: string) =>
  json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(LINE_SEPARATOR, "\u2028")
    .replaceAll(PARAGRAPH_SEPARATOR, "\u2029");

export const injectBootJson = (html: string, json: string) => {
  const element = `<script id="${BOOT_JSON_ELEMENT_ID}" type="application/json">${escapeForScript(json)}</script>`;
  const head = html.indexOf("</head>");

  return head === -1
    ? `${element}${html}`
    : `${html.slice(0, head)}${element}${html.slice(head)}`;
};

export const StaticRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const router = yield* HttpRouter.HttpRouter;
    const fs = yield* FileSystem.FileSystem;
    const bootJson = yield* BootJson;

    const assets = yield* HttpStaticServer.make({
      root: config.webRoot,
      index: undefined,
      cacheControl: IMMUTABLE,
    });

    const files = yield* HttpStaticServer.make({
      root: config.webRoot,
      index: undefined,
      cacheControl: "no-cache",
    });

    const indexFile = path.join(config.webRoot, "index.html");

    const securityHeaders = {
      "content-security-policy": contentSecurityPolicy(config.origin),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cross-origin-opener-policy": "same-origin",
    };

    const page = Effect.gen(function* () {
      const html = yield* fs.readFileString(indexFile).pipe(Effect.option);

      if (Option.isNone(html)) {
        return notFound;
      }

      const json = yield* bootJson.render;

      const body = Option.match(json, {
        onNone: () => html.value,
        onSome: (text) => injectBootJson(html.value, text),
      });

      return HttpServerResponse.text(body, {
        contentType: "text/html; charset=utf-8",
        headers: { "cache-control": "no-cache" },
      });
    });

    const serve = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const pathname = pathnameOf(request.url);

      const reserved = reservedPrefixOf(pathname);

      if (Option.isSome(reserved)) {
        return reserved.value === "/api" ? apiNotFound : notFound;
      }

      if (pathname === "/" || pathname === "/index.html") {
        return yield* page;
      }

      if (pathname.startsWith("/assets/")) {
        return yield* assets;
      }

      const file = yield* files.pipe(Effect.option);

      if (Option.isSome(file)) {
        return file.value;
      }

      return path.extname(pathname) === "" && acceptsHtml(request)
        ? yield* page
        : notFound;
    }).pipe(
      Effect.catchTag("HttpServerError", HttpServerRespondable.toResponse),
      Effect.map((response) =>
        HttpServerResponse.setHeaders(response, securityHeaders)
      )
    );

    yield* router.add("GET", "/*", serve);
    yield* router.add("*", "/api/*", Effect.succeed(apiNotFound));
  })
);
