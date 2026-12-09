import { isValidModelSpec } from "@cairn/domain/Types";
import type { ModelSpec, ProviderKind } from "@cairn/domain/Types";
import { Duration, Effect, Option, Schema } from "effect";
import type { Redacted } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export const EndpointProblem = Schema.Literals([
  "unreachable",
  "unauthorized",
  "no_models",
]);

export type EndpointProblem = typeof EndpointProblem.Type;

const PROBLEM_TEXT: { readonly [K in EndpointProblem]: string } = {
  unreachable: "did not answer. Check the address and that it is running.",
  unauthorized: "refused the request. Check its API key.",
  no_models: "answered without a model list. Add a model by its id.",
};

export class EndpointUnlisted extends Schema.TaggedError<EndpointUnlisted>()(
  "EndpointUnlisted",
  {
    message: Schema.String,
    baseUrl: Schema.String,
    problem: EndpointProblem,
  }
) {}

export const endpointProblemText = (
  baseUrl: string,
  problem: EndpointProblem
): string => `The endpoint at ${baseUrl} ${PROBLEM_TEXT[problem]}`;

const ModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String })),
});

const decodeModelList = HttpClientResponse.schemaBodyJson(ModelList);

const LIST_LIMIT = Duration.seconds(8);

export const ENDPOINT_MODEL_LIMIT = 512;

export const modelsUrlOf = (baseUrl: string): string =>
  `${baseUrl.replace(/\/+$/u, "")}/models`;

const REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 403]);

export const listEndpointModels = Effect.fn("EndpointModels.list")(function* (
  kind: ProviderKind,
  baseUrl: string,
  key: Option.Option<Redacted.Redacted>
): Effect.fn.Return<
  ReadonlyArray<ModelSpec>,
  EndpointUnlisted,
  HttpClient.HttpClient
> {
  const client = yield* HttpClient.HttpClient;

  const unlisted = (problem: EndpointProblem) =>
    new EndpointUnlisted({
      message: endpointProblemText(baseUrl, problem),
      baseUrl,
      problem,
    });

  const asked = HttpClientRequest.get(modelsUrlOf(baseUrl)).pipe(
    HttpClientRequest.acceptJson
  );

  const listed = yield* client
    .execute(
      Option.match(key, {
        onNone: () => asked,
        onSome: (token) => HttpClientRequest.bearerToken(asked, token),
      })
    )
    .pipe(
      Effect.mapError(() => unlisted("unreachable")),
      Effect.flatMap((response) => {
        if (REFUSED_STATUSES.has(response.status)) {
          return Effect.fail(unlisted("unauthorized"));
        }

        return response.status === 200
          ? decodeModelList(response).pipe(
              Effect.mapError(() => unlisted("no_models"))
            )
          : Effect.fail(unlisted("no_models"));
      }),
      Effect.timeoutOrElse({
        duration: LIST_LIMIT,
        orElse: () => Effect.fail(unlisted("unreachable")),
      })
    );

  const specs = [
    ...new Set(listed.data.map((model) => `${kind}/${model.id.trim()}`)),
  ]
    .filter(isValidModelSpec)
    .slice(0, ENDPOINT_MODEL_LIMIT);

  return specs.length > 0 ? specs : yield* unlisted("no_models");
});
