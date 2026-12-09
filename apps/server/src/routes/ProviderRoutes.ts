import {
  ConnectProvider,
  ProviderAccount,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { AccountId, BRAIN_KEY } from "@cairn/domain/Ids";
import {
  HttpUrl,
  isEndpointProvider,
  ProviderKind,
  Title,
} from "@cairn/domain/Types";
import type {
  CredentialSource,
  ModelSpec,
  ProviderAuthKind,
  ProviderHealth,
} from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import {
  endpointProblemText,
  listEndpointModels,
} from "@cairn/harness/providers/EndpointModels";
import type { EndpointProblem } from "@cairn/harness/providers/EndpointModels";
import {
  descriptorOf,
  PROVIDER_DESCRIPTORS,
  ProviderDescriptor,
  refuseApiKey,
  refuseOAuth,
} from "@cairn/harness/providers/ProviderAuthMethod";
import { ProviderRegistry } from "@cairn/harness/providers/ProviderRegistry";
import {
  CredentialVault,
  keyPrefixOf,
} from "@cairn/harness/vault/CredentialVault";
import type { ProviderSecret } from "@cairn/harness/vault/CredentialVault";
import {
  DateTime,
  Duration,
  Effect,
  Option,
  Redacted,
  Result,
  Schedule,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { hexOf } from "../auth/Tokens.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { firstRoute, json, readBody, refuse, route } from "./Http.ts";
import type { Route } from "./Http.ts";

export const ConnectRequest = Schema.Struct({
  provider: ProviderKind,
  apiKey: Schema.String.check(Schema.isMaxLength(8192)),
  label: Schema.optionalKey(Title),
  baseUrl: Schema.optionalKey(HttpUrl),
  probe: Schema.optionalKey(Schema.Boolean),
});

export const RefreshRequest = Schema.Struct({ accountId: AccountId });

export const OAuthStartRequest = Schema.Struct({ provider: ProviderKind });

export const OAuthCallbackRequest = Schema.Struct({
  provider: ProviderKind,
  accessToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8192)
  ),
  refreshToken: Schema.String.check(Schema.isMaxLength(8192)),
  expiresAt: Schema.Int,
  label: Schema.optionalKey(Title),
});

const LISTED_POLL = Schedule.spaced("25 millis");

const LISTED_TIMEOUT = Duration.seconds(5);

const isKeyless = (provider: ProviderKind, apiKey: string): boolean => {
  const need = descriptorOf(provider).credential;

  return need === "none" || (need === "optional" && apiKey.trim().length === 0);
};

interface Connection {
  readonly provider: ProviderKind;
  readonly label: Title;
  readonly authKind: ProviderAuthKind;
  readonly source: CredentialSource;
  readonly secret: Option.Option<ProviderSecret>;
  readonly keyPrefix: Option.Option<string>;
  readonly baseUrl: Option.Option<typeof HttpUrl.Type>;
  readonly probe: boolean;
}

interface Probe {
  readonly health: ProviderHealth;
  readonly models: ReadonlyArray<ModelSpec>;
  readonly problem: Option.Option<EndpointProblem>;
}

interface Endpoint {
  readonly provider: ProviderKind;
  readonly baseUrl: Option.Option<string>;
  readonly key: Option.Option<Redacted.Redacted>;
  readonly known: ReadonlyArray<ModelSpec>;
}

const keyOf = (
  secret: Option.Option<ProviderSecret>
): Option.Option<Redacted.Redacted> =>
  Option.flatMap(secret, (found) =>
    found._tag === "ApiKey" ? Option.some(found.key) : Option.none()
  );

const baseUrlOf = (endpoint: Endpoint): Option.Option<string> =>
  Option.orElse(
    endpoint.baseUrl,
    () => descriptorOf(endpoint.provider).defaultBaseUrl
  );

const probed = (accountId: AccountId, endpoint: Endpoint, probe: Probe) =>
  json({
    accountId,
    health: probe.health,
    models: probe.models,
    problem: Option.getOrNull(probe.problem),
    message: Option.getOrNull(
      Option.flatMap(probe.problem, (problem) =>
        Option.map(baseUrlOf(endpoint), (baseUrl) =>
          endpointProblemText(baseUrl, problem)
        )
      )
    ),
  });

export const makeProviderRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const vault = yield* CredentialVault;
  const registry = yield* ProviderRegistry;
  const access = yield* DomainAccess;
  const random = yield* SecureRandom.SecureRandom;
  const client = yield* HttpClient.HttpClient;

  const probeCatalog = (provider: ProviderKind) =>
    registry.runnable.pipe(
      Effect.map((specs): Probe => {
        const prefix = `${descriptorOf(provider).piProviderId}/`;
        const models = specs.filter((spec) => spec.startsWith(prefix));

        return {
          health: models.length > 0 ? "ok" : "failing",
          models,
          problem: Option.none(),
        };
      })
    );

  const probeEndpoint = (endpoint: Endpoint): Effect.Effect<Probe> =>
    Option.match(baseUrlOf(endpoint), {
      onNone: () =>
        Effect.succeed<Probe>({
          health: "failing",
          models: endpoint.known,
          problem: Option.some("unreachable"),
        }),
      onSome: (baseUrl) =>
        listEndpointModels(endpoint.provider, baseUrl, endpoint.key).pipe(
          Effect.map((models): Probe => ({
            health: "ok",
            models,
            problem: Option.none(),
          })),
          Effect.catchTag("EndpointUnlisted", (unlisted) =>
            Effect.logInfo(unlisted.message).pipe(
              Effect.as<Probe>(
                unlisted.problem === "no_models"
                  ? {
                      health: "unknown",
                      models: [],
                      problem: Option.some(unlisted.problem),
                    }
                  : {
                      health: "failing",
                      models: endpoint.known,
                      problem: Option.some(unlisted.problem),
                    }
              )
            )
          ),
          Effect.provideService(HttpClient.HttpClient, client)
        ),
    });

  const record = (accountId: AccountId, probe: Probe) =>
    access.run(
      Effect.gen(function* () {
        const accounts = yield* ProviderAccount;

        yield* accounts.send(
          new RecordProbe({
            accountId,
            health: probe.health,
            availableModels: probe.models,
          })
        );
      })
    );

  const accountOf = (accountId: AccountId) =>
    access
      .run(
        Effect.gen(function* () {
          const view = yield* SettingsView;

          return yield* view.get(BRAIN_KEY);
        })
      )
      .pipe(
        Effect.map(
          Option.flatMap((settings) =>
            Option.fromUndefinedOr(
              settings.providers.flatMap(
                (line): ReadonlyArray<ConnectedProvider> =>
                  line.accountId === accountId &&
                  line.account._tag === "Connected"
                    ? [line.account]
                    : []
              )[0]
            )
          )
        ),
        Effect.orElseSucceed(() => Option.none<ConnectedProvider>())
      );

  const listed = (accountId: AccountId) =>
    Effect.map(accountOf(accountId), Option.isSome);

  const connect = Effect.fn("ProviderRoutes.connect")(function* (
    connection: Connection
  ) {
    const accountId = AccountId.make(
      `acct-${connection.provider}-${hexOf(yield* random.randomBytes(4))}`
    );

    if (Option.isSome(connection.secret)) {
      yield* vault.setProvider(accountId, connection.secret.value);
    }

    yield* access.run(
      Effect.gen(function* () {
        const accounts = yield* ProviderAccount;

        yield* accounts.send(
          new ConnectProvider({
            accountId,
            provider: connection.provider,
            label: connection.label,
            authKind: connection.authKind,
            source: connection.source,
            keyPrefix: connection.keyPrefix,
            baseUrl: connection.baseUrl,
          })
        );
      })
    );

    const endpoint: Endpoint = {
      provider: connection.provider,
      baseUrl: connection.baseUrl,
      key: keyOf(connection.secret),
      known: [],
    };

    if (!connection.probe) {
      return probed(accountId, endpoint, {
        health: "unknown",
        models: [],
        problem: Option.none(),
      });
    }

    yield* listed(accountId).pipe(
      Effect.repeat({ until: Boolean, schedule: LISTED_POLL }),
      Effect.timeoutOption(LISTED_TIMEOUT)
    );

    const probe = isEndpointProvider(connection.provider)
      ? yield* probeEndpoint(endpoint)
      : yield* probeCatalog(connection.provider);

    yield* record(accountId, probe);

    return probed(accountId, endpoint, probe);
  });

  const answer = (connection: Connection) =>
    connect(connection).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("connecting a provider failed", cause).pipe(
          Effect.as(refuse(500, "connect_failed"))
        )
      )
    );

  const encodeDescriptors = Schema.encodeEffect(
    Schema.Array(ProviderDescriptor)
  );

  const methods = route("GET", "/api/providers/methods", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* encodeDescriptors(PROVIDER_DESCRIPTORS).pipe(
        Effect.map((descriptors) => json({ providers: descriptors })),
        Effect.orElseSucceed(() => refuse(500, "descriptors_unavailable"))
      );
    })
  );

  const connectApiKey = route("POST", "/api/providers/connect", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, ConnectRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          "Send { provider, apiKey } with an optional label, baseUrl and probe."
        );
      }

      const label =
        body.value.label ?? Title.make(descriptorOf(body.value.provider).label);
      const baseUrl = Option.fromUndefinedOr(body.value.baseUrl);
      const probe = body.value.probe ?? false;

      if (isKeyless(body.value.provider, body.value.apiKey)) {
        return yield* answer({
          provider: body.value.provider,
          label,
          authKind: "custom",
          source: "custom",
          secret: Option.none(),
          keyPrefix: Option.none(),
          baseUrl,
          probe,
        });
      }

      const key = Redacted.make(body.value.apiKey);
      const refusal = refuseApiKey(body.value.provider, key);

      if (Option.isSome(refusal)) {
        return refuse(400, refusal.value, "This key cannot be used here.");
      }

      return yield* answer({
        provider: body.value.provider,
        label,
        authKind: "api",
        source: "vault",
        secret: Option.some({ _tag: "ApiKey", key }),
        keyPrefix: keyPrefixOf(key),
        baseUrl,
        probe,
      });
    })
  );

  const refresh = route("POST", "/api/providers/refresh", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, RefreshRequest);

      if (Option.isNone(body)) {
        return refuse(400, "bad_request", "Send { accountId }.");
      }

      const { accountId } = body.value;
      const account = yield* accountOf(accountId);

      if (Option.isNone(account)) {
        return refuse(404, "no_account", "No such connected provider.");
      }

      if (!isEndpointProvider(account.value.provider)) {
        return refuse(
          400,
          "not_an_endpoint",
          "Only an endpoint provider has a model list to ask for again."
        );
      }

      const endpoint: Endpoint = {
        provider: account.value.provider,
        baseUrl: account.value.baseUrl,
        key: keyOf(yield* vault.provider(accountId)),
        known: account.value.availableModels,
      };
      const probe = yield* probeEndpoint(endpoint);

      yield* record(accountId, probe);

      return probed(accountId, endpoint, probe);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("refreshing a provider failed", cause).pipe(
          Effect.as(refuse(500, "refresh_failed"))
        )
      )
    )
  );

  const oauthStart = route("POST", "/api/providers/oauth/start", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, OAuthStartRequest);
      const oauth = Option.flatMap(body, (found) =>
        Option.fromUndefinedOr(
          descriptorOf(found.provider).methods.find(
            (method) => method.kind === "oauth"
          )
        )
      );

      if (Option.isNone(oauth)) {
        return refuse(400, "no_oauth", "This provider has no sign-in flow.");
      }

      return refuse(
        501,
        "oauth_flow_unavailable",
        `Sign in to ${oauth.value.label} elsewhere and paste the tokens to /api/providers/oauth/callback.`
      );
    })
  );

  const oauthCallback = route(
    "POST",
    "/api/providers/oauth/callback",
    (request) =>
      Effect.gen(function* () {
        const actor = yield* actorOf(gate, request, "device");

        if (Result.isFailure(actor)) {
          return actor.failure;
        }

        const body = yield* readBody(request, OAuthCallbackRequest);

        if (Option.isNone(body)) {
          return refuse(
            400,
            "bad_request",
            "Send { provider, accessToken, refreshToken, expiresAt }."
          );
        }

        const accessToken = Redacted.make(body.value.accessToken);
        const refusal = refuseOAuth(body.value.provider, accessToken);

        if (Option.isSome(refusal)) {
          return refuse(
            400,
            refusal.value,
            "This sign-in cannot be used here."
          );
        }

        return yield* answer({
          provider: body.value.provider,
          label:
            body.value.label ??
            Title.make(descriptorOf(body.value.provider).label),
          authKind: "oauth",
          source: "vault",
          secret: Option.some({
            _tag: "OAuth",
            accessToken,
            refreshToken: Redacted.make(body.value.refreshToken),
            expiresAt: DateTime.makeUnsafe(body.value.expiresAt),
          }),
          keyPrefix: Option.none(),
          baseUrl: Option.none(),
          probe: true,
        });
      })
  );

  return firstRoute([
    methods,
    connectApiKey,
    refresh,
    oauthStart,
    oauthCallback,
  ]) satisfies Route;
});
