import type { Actor } from "@cairn/domain/Auth";
import type { Refusal } from "@cairn/domain/wire/Refusal";
import { Effect, Option, Schema } from "effect";
import type { Scope } from "effect";
import { Headers, HttpServerResponse } from "effect/http";
import type { HttpPlatform, HttpServerRequest } from "effect/http";

export const NO_STORE: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
};

export type Response = HttpServerResponse.HttpServerResponse;

export type Request = HttpServerRequest.HttpServerRequest;

export type RouteEffect = Effect.Effect<
  Response,
  never,
  Scope.Scope | HttpPlatform.HttpPlatform
>;

export type RouteResult = Option.Option<RouteEffect>;

export type Route = (request: Request, path: string) => RouteResult;

export const json = (body: unknown, status = 200): Response =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

export const refuse = (
  status: number,
  code: string,
  message?: string
): Response =>
  json(
    (message === undefined ? { code } : { code, message }) satisfies Refusal,
    status
  );

export const notFound = (): Response => refuse(404, "not_found");

export const unauthenticated = (): Response =>
  refuse(
    401,
    "unauthenticated",
    "Sign in: pair this device or send a bearer token."
  );

export const forbidden = (message: string): Response =>
  refuse(403, "forbidden", message);

export const urlOf = (request: Request): URL =>
  new URL(request.url, "http://cairn.invalid");

export const pathOf = (request: Request): string => urlOf(request).pathname;

export const queryOf = (
  request: Request,
  name: string
): Option.Option<string> =>
  Option.fromNullishOr(urlOf(request).searchParams.get(name));

export const isUpgrade = (request: Request): boolean =>
  Option.exists(
    Headers.get(request.headers, "upgrade"),
    (value) => value.toLowerCase() === "websocket"
  );

export const withoutQuery = (request: Request, name: string): string => {
  const url = urlOf(request);

  url.searchParams.delete(name);

  return `${url.pathname}${url.search}`;
};

export const JSON_MEDIA_TYPES: ReadonlyArray<string> = [
  "application/json",
  "application/x-ndjson",
  "application/ndjson",
];

export const BODY_METHODS: ReadonlyArray<string> = [
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
];

export const mediaTypeOf = (request: Request): Option.Option<string> =>
  Option.map(Headers.get(request.headers, "content-type"), (value) =>
    (value.split(";")[0] ?? "").trim().toLowerCase()
  );

export const carriesBody = (request: Request): boolean =>
  Headers.has(request.headers, "transfer-encoding") ||
  Option.exists(
    Headers.get(request.headers, "content-length"),
    (length) => length.trim() !== "0"
  );

export const contentTypeAllowed = (request: Request): boolean =>
  !BODY_METHODS.includes(request.method) ||
  !carriesBody(request) ||
  Option.exists(mediaTypeOf(request), (type) =>
    JSON_MEDIA_TYPES.includes(type)
  );

export const readBody = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  request: Request,
  schema: S
): Effect.Effect<Option.Option<S["Type"]>> =>
  contentTypeAllowed(request)
    ? request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.option
      )
    : Effect.succeedNone;

export const route =
  (
    method: string,
    path: string,
    handle: (request: Request) => RouteEffect
  ): Route =>
  (request, current) =>
    current === path && request.method === method
      ? Option.some(handle(request))
      : Option.none();

export const firstRoute =
  (routes: ReadonlyArray<Route>): Route =>
  (request, path) => {
    for (const candidate of routes) {
      const result = candidate(request, path);

      if (Option.isSome(result)) {
        return result;
      }
    }

    return Option.none();
  };

export const isDeviceActor = (actor: Actor): boolean =>
  actor._tag !== "PeerBrain";
