import { BlockList, isIP } from "node:net";

import { Context, DateTime, Effect, Layer, Option, Ref, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export const HealthStatus = Schema.Struct({
  ready: Schema.Boolean,
  startedAt: Schema.DateTimeUtc,
  pid: Schema.Int,
});

export type HealthStatus = typeof HealthStatus.Type;

const encodeHealthStatus = Schema.encodeEffect(
  Schema.toCodecJson(HealthStatus)
);

export class Health extends Context.Service<
  Health,
  {
    readonly markReady: Effect.Effect<void>;
    readonly isReady: Effect.Effect<boolean>;
    readonly status: Effect.Effect<HealthStatus>;
  }
>()("cairn/server/http/Health") {
  static readonly layer = Layer.effect(
    Health,
    Effect.gen(function* () {
      const ready = yield* Ref.make(false);
      const startedAt = yield* DateTime.now;

      return Health.of({
        markReady: Ref.set(ready, true),
        isReady: Ref.get(ready),
        status: Effect.map(Ref.get(ready), (isReady) => ({
          ready: isReady,
          startedAt,
          pid: process.pid,
        })),
      });
    })
  );
}

const loopback = new BlockList();

loopback.addSubnet("127.0.0.0", 8, "ipv4");

loopback.addAddress("::1", "ipv6");

export const isLoopbackAddress = (address: string) => {
  const plain = address.replace(/^::ffff:/iu, "");
  const family = isIP(plain);

  if (family === 0) {
    return false;
  }

  return loopback.check(plain, family === 4 ? "ipv4" : "ipv6");
};

export const isDirectLoopback = (
  request: HttpServerRequest.HttpServerRequest
) =>
  request.headers["x-forwarded-for"] === undefined &&
  Option.exists(request.remoteAddress, isLoopbackAddress);

export const HealthRoute = HttpRouter.add(
  "GET",
  "/_cairn/health",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (!isDirectLoopback(request)) {
      return HttpServerResponse.text("Not found.\n", { status: 404 });
    }

    const health = yield* Health;

    const body = yield* encodeHealthStatus(yield* health.status).pipe(
      Effect.orDie
    );

    return HttpServerResponse.jsonUnsafe(body, {
      headers: { "cache-control": "no-store" },
    });
  })
);
