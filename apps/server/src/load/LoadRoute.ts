import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { forwardedPeer } from "../http/Request.ts";
import { PeerPath } from "./PeerPath.ts";

export const LOAD_REPORT_PATH = "/api/load-report";

export const LoadReport = Schema.Struct({
  interactiveMs: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: 600_000 })
  ),
  requestsBeforeInteractive: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 1000 })
  ),
  standalone: Schema.Boolean,
});

export type LoadReport = typeof LoadReport.Type;

const noStore = { "cache-control": "no-store" };

export const LoadRoute = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const paths = yield* PeerPath;

    yield* router.add(
      "POST",
      LOAD_REPORT_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        const parsed = yield* HttpServerRequest.schemaBodyJson(LoadReport).pipe(
          Effect.option
        );

        if (Option.isNone(parsed)) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: "invalid_input",
              message:
                "The load report is not valid JSON in the LoadReport shape. Nothing was logged; fix the client.",
              retryable: false,
            },
            { status: 400, headers: noStore }
          );
        }

        const path = yield* Option.match(forwardedPeer(request), {
          onNone: () => Effect.succeed("unknown" as const),
          onSome: (ip) => paths.pathOf(ip),
        });

        const at = yield* DateTime.now;

        yield* Effect.logInfo("load report").pipe(
          Effect.annotateLogs({
            event: "load.report",
            interactiveMs: Math.round(parsed.value.interactiveMs),
            requestsBeforeInteractive: parsed.value.requestsBeforeInteractive,
            derp: path === "derp",
            path,
            userAgent: request.headers["user-agent"] ?? "unknown",
            standalone: parsed.value.standalone,
            at: DateTime.formatIso(at),
          })
        );

        return HttpServerResponse.empty({ status: 204, headers: noStore });
      }).pipe(Effect.withSpan("LoadRoute.report"))
    );
  })
);
