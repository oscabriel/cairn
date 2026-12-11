import { CairnApi } from "@cairn/domain/CairnApi";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import { DOMAIN_PATH, WhoAmI } from "./AuthCommands.ts";
import { authorized, BrainRequestFailed, getJson } from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { trimUrl } from "./HostsStore.ts";

export type DomainApi = Effect.Success<ReturnType<typeof CairnApi.clientHttp>>;

export const readDomain = Effect.fn("DomainClient.readDomain")(function* <
  A,
  E,
  R,
>(
  target: BrainTarget,
  operation: string,
  use: (api: DomainApi) => Effect.Effect<A, E, R>
) {
  yield* getJson(target, "/api/auth/whoami", operation, WhoAmI);

  const client = yield* HttpClient.HttpClient;
  const withToken = HttpClient.mapRequest(client, (request) =>
    authorized(request, target.token)
  );

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const api = yield* CairnApi.clientHttp(
        `${trimUrl(target.url)}${DOMAIN_PATH}`
      );

      return yield* use(api);
    })
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, withToken),
    Effect.mapError(
      () =>
        new BrainRequestFailed({
          message: `The brain's answer was not understood while ${operation}. Check this CLI and the brain run the same Cairn version.`,
          operation,
          reason: "bad_response",
          retryable: false,
        })
    )
  );
});

export const printableJson = Effect.fn("DomainClient.printableJson")(function* <
  S extends Schema.Top & { readonly EncodingServices: never },
>(schema: S, value: S["Type"]) {
  const encoded = yield* Schema.encodeEffect(Schema.toCodecJson(schema))(
    value
  ).pipe(Effect.orDie);

  return JSON.stringify(encoded, null, 2);
});
