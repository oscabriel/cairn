import { isIP } from "node:net";

import { Cache, Context, Effect, Exit, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ServerConfig } from "../Config.ts";
import { isLoopbackAddress } from "./Health.ts";
import { forwardedPeer } from "./Request.ts";
import { Tailscale } from "./Tailscale.ts";

export const PEER_HEADER = "x-cairn-peer";

export const USER_HEADER = "x-cairn-user";

export class IdentityRefused extends Schema.TaggedError<IdentityRefused>()(
  "IdentityRefused",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "no_peer",
      "not_an_ip",
      "not_on_tailnet",
      "tagged_node",
      "not_the_owner",
      "lookup_failed",
    ]),
  }
) {}

export const LOOKUP_FAILURES_TO_CLOSE = 2;

export const ADMITTED_TTL = "30 seconds";

export const NOT_FOUND_TTL = "5 seconds";

const fromLoopback = (request: HttpServerRequest.HttpServerRequest) =>
  Option.exists(request.remoteAddress, isLoopbackAddress);

export class Identity extends Context.Service<
  Identity,
  {
    admit(peer: string): Effect.Effect<string, IdentityRefused>;
    viewerOf(
      request: HttpServerRequest.HttpServerRequest
    ): Option.Option<string>;
    stillAdmitted(
      request: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<boolean>;
  }
>()("cairn/server/http/Identity") {
  static readonly layerNoDeps = Layer.effect(
    Identity,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const tailscale = yield* Tailscale;

      const whois = yield* Cache.makeWith((ip: string) => tailscale.whois(ip), {
        capacity: 1024,
        timeToLive: (exit) => {
          if (Exit.isFailure(exit)) {
            return 0;
          }

          return Option.isSome(exit.value) ? ADMITTED_TTL : NOT_FOUND_TTL;
        },
      });

      const admit = Effect.fn("Identity.admit")(function* (peer: string) {
        if (peer === "") {
          return yield* new IdentityRefused({
            message:
              "Identity refused a request with no peer address from Caddy.",
            reason: "no_peer",
          });
        }

        if (isIP(peer) === 0) {
          return yield* new IdentityRefused({
            message: "Identity refused a peer that is not an IP address.",
            reason: "not_an_ip",
          });
        }

        const found = yield* Cache.get(whois, peer).pipe(
          Effect.catchTag("TailscaleUnavailable", (error) =>
            Effect.fail(
              new IdentityRefused({
                message: `Identity could not ask tailscaled about the peer: ${error.message}`,
                reason: "lookup_failed",
              })
            )
          )
        );

        if (Option.isNone(found)) {
          return yield* new IdentityRefused({
            message: "Identity refused an address that is not a tailnet peer.",
            reason: "not_on_tailnet",
          });
        }

        if (found.value.tags.length > 0) {
          return yield* new IdentityRefused({
            message: `Identity refused tagged node ${found.value.nodeName}.`,
            reason: "tagged_node",
          });
        }

        if (found.value.loginName !== config.owner) {
          return yield* new IdentityRefused({
            message: `Identity refused node ${found.value.nodeName}, which belongs to another login.`,
            reason: "not_the_owner",
          });
        }

        return config.owner;
      });

      const viewerOf = (request: HttpServerRequest.HttpServerRequest) =>
        request.headers[USER_HEADER] === config.owner
          ? Option.some(config.owner)
          : Option.none();

      const lookupFailures = new WeakMap<
        HttpServerRequest.HttpServerRequest,
        number
      >();

      const stillAdmitted = Effect.fn("Identity.stillAdmitted")(function* (
        request: HttpServerRequest.HttpServerRequest
      ) {
        const peer = forwardedPeer(request);

        if (Option.isNone(peer)) {
          return false;
        }

        return yield* admit(peer.value).pipe(
          Effect.as(true),
          Effect.tap(() =>
            Effect.sync(() => {
              lookupFailures.delete(request);
            })
          ),
          Effect.catchTag("IdentityRefused", (refused) =>
            Effect.sync(() => {
              if (refused.reason !== "lookup_failed") {
                return false;
              }

              const failures = (lookupFailures.get(request) ?? 0) + 1;

              lookupFailures.set(request, failures);

              return failures < LOOKUP_FAILURES_TO_CLOSE;
            })
          )
        );
      });

      return Identity.of({ admit, viewerOf, stillAdmitted });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Tailscale.layer));

  static readonly layerLoopbackOwner = Layer.effect(
    Identity,
    Effect.gen(function* () {
      const config = yield* ServerConfig;

      return Identity.of({
        admit: () => Effect.succeed(config.owner),
        viewerOf: (request) =>
          fromLoopback(request) ? Option.some(config.owner) : Option.none(),
        stillAdmitted: (request) => Effect.succeed(fromLoopback(request)),
      });
    })
  );
}

const refusal = HttpServerResponse.text(
  "Cairn admits only its owner's devices on the tailnet.\n",
  { status: 403, headers: { "cache-control": "no-store" } }
);

const UNLOGGED_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
]);

const viaMainProxy = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers[PEER_HEADER] === undefined &&
  (request.headers.via !== undefined ||
    request.headers[USER_HEADER] !== undefined);

const tooEarly = HttpServerResponse.text("Too early: send again.\n", {
  status: 425,
  headers: { "cache-control": "no-store" },
});

const notFound = HttpServerResponse.text("Not found.\n", {
  status: 404,
  headers: { "cache-control": "no-store" },
});

export const AuthRoute = HttpRouter.add(
  "GET",
  "/_cairn/auth",
  Effect.gen(function* () {
    const identity = yield* Identity;
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (viaMainProxy(request)) {
      return notFound;
    }

    const peer = request.headers[PEER_HEADER] ?? "";

    if (peer === "" && request.headers["early-data"] === "1") {
      yield* Effect.logInfo("auth request in early data").pipe(
        Effect.annotateLogs({ event: "auth-too-early" })
      );

      return tooEarly;
    }

    if (peer === "") {
      yield* Effect.logWarning("auth request without a peer").pipe(
        Effect.annotateLogs({
          event: "no-peer",
          headers: Object.fromEntries(
            Object.entries(request.headers).filter(
              ([name]) => !UNLOGGED_HEADERS.has(name)
            )
          ),
        })
      );
    }

    return yield* identity.admit(peer).pipe(
      Effect.map((login) =>
        HttpServerResponse.empty({
          status: 200,
          headers: { [USER_HEADER]: login, "cache-control": "no-store" },
        })
      ),
      Effect.catchTag("IdentityRefused", (refused) =>
        Effect.logInfo("auth refused").pipe(
          Effect.annotateLogs({
            event: "auth-refused",
            peer,
            reason: refused.reason,
          }),
          Effect.as(refusal)
        )
      )
    );
  })
);
