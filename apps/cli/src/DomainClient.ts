import { CairnApi } from "@cairn/domain/CairnApi";
import { Effect, Predicate, Schema } from "effect";
import { HttpClient } from "effect/http";
import { RpcClientError } from "effect/rpc";

import { DOMAIN_PATH, WhoAmI } from "./AuthCommands.ts";
import { authorized, BrainRequestFailed, getJson } from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { trimUrl } from "./HostsStore.ts";

export type DomainApi = Effect.Success<ReturnType<typeof CairnApi.clientHttp>>;

const NOT_UNDERSTOOD = new Set([
  "RpcClientDefect",
  "DecodeError",
  "EncodeError",
  "EmptyBodyError",
]);

const transportFailure = (
  error: RpcClientError.RpcClientError,
  operation: string
): BrainRequestFailed => {
  const kind =
    error.reason._tag === "HttpError" ? error.reason.kind : error.reason._tag;

  return NOT_UNDERSTOOD.has(kind)
    ? new BrainRequestFailed({
        message: `The brain's answer was not understood while ${operation}. Check this CLI and the brain run the same Cairn version.`,
        operation,
        reason: "bad_response",
        retryable: false,
      })
    : new BrainRequestFailed({
        message: `The brain could not be reached while ${operation}: ${error.message}. Check the URL and that the brain is running.`,
        operation,
        reason: "unreachable",
        retryable: true,
      });
};

export const domainFailureOf = (
  error: unknown,
  operation: string
): BrainRequestFailed => {
  if (error instanceof RpcClientError.RpcClientError) {
    return transportFailure(error, operation);
  }

  if (
    Predicate.isTagged(error, "Forbidden") ||
    Predicate.isTagged(error, "Unauthenticated")
  ) {
    return new BrainRequestFailed({
      message: `The brain refused this device's token while ${operation}. Run cairn pair to pair this device again.`,
      operation,
      reason: "unauthorized",
      retryable: false,
    });
  }

  if (Predicate.isTagged(error, "ConsistencyTimeout")) {
    return new BrainRequestFailed({
      message: `The brain did not confirm in time while ${operation}. Run the command again to see where it stands.`,
      operation,
      reason: "refused",
      retryable: true,
    });
  }

  return new BrainRequestFailed({
    message: `The brain refused ${operation}${Predicate.hasProperty(error, "_tag") ? ` (${String(error._tag)})` : ""}.`,
    operation,
    reason: "refused",
    retryable: false,
  });
};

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
    Effect.mapError((error) => domainFailureOf(error, operation))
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
