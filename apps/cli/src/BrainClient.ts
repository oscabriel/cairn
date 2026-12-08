import { Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { trimUrl } from "./HostsStore.ts";

export const BrainRequestFailure = Schema.Literals([
  "unreachable",
  "unauthorized",
  "refused",
  "bad_response",
]);

export type BrainRequestFailure = typeof BrainRequestFailure.Type;

export class BrainRequestFailed extends Schema.TaggedError<BrainRequestFailed>()(
  "BrainRequestFailed",
  {
    message: Schema.String,
    operation: Schema.String,
    reason: BrainRequestFailure,
    retryable: Schema.Boolean,
  }
) {}

export interface BrainTarget {
  readonly url: string;
  readonly token: Option.Option<Redacted.Redacted>;
}

export const Refusal = Schema.Struct({
  code: Schema.String,
  message: Schema.optionalKey(Schema.String),
});

const decodeRefusal = Schema.decodeUnknownOption(Refusal);

const refusalOf = (status: number, body: unknown, operation: string) => {
  const refusal = decodeRefusal(body);
  const detail = Option.match(refusal, {
    onNone: () => "",
    onSome: (found) =>
      found.message === undefined
        ? ` (${found.code})`
        : ` (${found.code}): ${found.message}`,
  });

  return new BrainRequestFailed({
    message: `The brain answered ${String(status)} while ${operation}${detail}`,
    operation,
    reason: status === 401 || status === 403 ? "unauthorized" : "refused",
    retryable: status >= 500,
  });
};

export const authorized = (
  request: HttpClientRequest.HttpClientRequest,
  token: Option.Option<Redacted.Redacted>
): HttpClientRequest.HttpClientRequest =>
  Option.match(token, {
    onNone: () => request,
    onSome: (secret) =>
      HttpClientRequest.bearerToken(request, Redacted.value(secret)),
  });

export const send = Effect.fn("BrainClient.send")(function* <
  S extends Schema.Top & { readonly DecodingServices: never },
>(request: HttpClientRequest.HttpClientRequest, operation: string, schema: S) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(request).pipe(
    Effect.mapError(
      (cause) =>
        new BrainRequestFailed({
          message: `The brain could not be reached while ${operation}: ${cause.message}. Check the URL and that the brain is running.`,
          operation,
          reason: "unreachable",
          retryable: true,
        })
    )
  );
  const body = yield* response.json.pipe(Effect.option);

  if (response.status < 200 || response.status >= 300) {
    return yield* refusalOf(response.status, Option.getOrNull(body), operation);
  }

  if (Option.isNone(body)) {
    return yield* new BrainRequestFailed({
      message: `The brain sent a body that was not JSON while ${operation}. Check the URL points at a Cairn brain.`,
      operation,
      reason: "bad_response",
      retryable: false,
    });
  }

  return yield* Schema.decodeEffect(schema)(body.value).pipe(
    Effect.mapError(
      () =>
        new BrainRequestFailed({
          message: `The brain's answer was not understood while ${operation}. Check the brain and this CLI run the same Cairn version.`,
          operation,
          reason: "bad_response",
          retryable: false,
        })
    )
  );
});

export const getJson = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  target: BrainTarget,
  pathname: string,
  operation: string,
  schema: S
) =>
  send(
    authorized(
      HttpClientRequest.get(`${trimUrl(target.url)}${pathname}`),
      target.token
    ),
    operation,
    schema
  );

export const postJson = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  target: BrainTarget,
  pathname: string,
  body: unknown,
  operation: string,
  schema: S
) =>
  send(
    authorized(
      HttpClientRequest.post(`${trimUrl(target.url)}${pathname}`).pipe(
        HttpClientRequest.bodyJsonUnsafe(body)
      ),
      target.token
    ),
    operation,
    schema
  );

export const Health = Schema.Struct({
  ok: Schema.Boolean,
  brainId: Schema.String,
  name: Schema.String,
  version: Schema.String,
  protocolVersion: Schema.Finite,
});
