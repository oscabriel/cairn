import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { SessionHello } from "../rpc/SessionHandlers.ts";

export const BUILD_PATH = "/api/build";

const ServerBuild = Schema.Struct({ build: Schema.String });

const buildJson = HttpServerResponse.schemaJson(ServerBuild);

export const BuildRoute = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const hello = yield* SessionHello;

    yield* router.add(
      "GET",
      BUILD_PATH,
      buildJson(
        { build: hello.build },
        { headers: { "cache-control": "no-store" } }
      ).pipe(
        Effect.catchTag("HttpBodyError", () =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                code: "internal",
                message:
                  "The build id could not be encoded. Report this with the time it happened.",
                retryable: false,
              },
              { status: 500, headers: { "cache-control": "no-store" } }
            )
          )
        ),
        Effect.withSpan("BuildRoute.build")
      )
    );
  })
);
