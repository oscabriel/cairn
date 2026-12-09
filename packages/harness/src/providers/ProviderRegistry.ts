import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import type { AccountId } from "@cairn/domain/Ids";
import { ModelCatalogPort } from "@cairn/domain/Ports";
import type {
  ModelAvailability,
  ModelUnavailableReason,
} from "@cairn/domain/Ports";
import {
  isEndpointProvider,
  isValidModelSpec,
  ModelSpec,
  ProviderKind,
  ThinkingLevel,
} from "@cairn/domain/Types";
import type { CredentialSource } from "@cairn/domain/Types";
import type {
  Api,
  ApiKeyAuth,
  AuthOperationOptions,
  Credential,
  CredentialStore,
  Model,
  Models,
  Provider,
} from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  Config,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";

import { CredentialVault } from "../vault/CredentialVault.ts";
import type { ProviderSecret } from "../vault/CredentialVault.ts";
import {
  ANTHROPIC_PROVIDER,
  guardedAuthContext,
  safeBuiltinProviders,
} from "./AnthropicGuard.ts";
import { HostFallback } from "./HostFallback.ts";
import { ProviderAccounts } from "./ProviderAccounts.ts";
import type { ProviderAccountRecord } from "./ProviderAccounts.ts";
import {
  descriptorOf,
  piProviderIdFor,
  PROVIDER_DESCRIPTORS,
  refuseApiKey,
  refuseOAuth,
} from "./ProviderAuthMethod.ts";
import type { ProviderDescriptor } from "./ProviderAuthMethod.ts";

export class ExtraProviders extends Context.Reference<ReadonlyArray<Provider>>(
  "cairn/harness/providers/ProviderRegistry/ExtraProviders",
  { defaultValue: () => [] }
) {}

export const ModelRefusalReason = Schema.Literals([
  "malformed",
  "role_alias",
  "unknown_provider",
  "no_account",
  "not_in_catalog",
  "not_enabled",
  "no_credential",
  "refused_credential",
  "unhealthy",
  "plan_window_closed",
]);

export type ModelRefusalReason = typeof ModelRefusalReason.Type;

export class ModelRefused extends Schema.TaggedError<ModelRefused>()(
  "ModelRefused",
  {
    message: Schema.String,
    spec: Schema.String,
    reason: ModelRefusalReason,
  }
) {}

export const UNAVAILABLE_REASON: {
  readonly [K in ModelRefusalReason]: ModelUnavailableReason;
} = {
  malformed: "not_in_catalog",
  role_alias: "not_in_catalog",
  unknown_provider: "not_in_catalog",
  no_account: "not_in_catalog",
  not_in_catalog: "not_in_catalog",
  not_enabled: "not_in_catalog",
  no_credential: "no_credential",
  refused_credential: "no_credential",
  unhealthy: "unhealthy",
  plan_window_closed: "plan_window_closed",
};

const REFUSAL_TEXT: { readonly [K in ModelRefusalReason]: string } = {
  malformed:
    "is not a model spec. Name a model as provider/modelId, with :level for a thinking level.",
  role_alias:
    "is a role name. Roles were retired; name a model as provider/modelId.",
  unknown_provider: "names a provider Cairn does not know.",
  no_account:
    "names a provider with no connected account. Connect it in Settings.",
  not_in_catalog: "is not in its provider's model catalog.",
  not_enabled: "is not enabled for its account. Enable it in Settings.",
  no_credential: "has no usable credential. Add one in Settings.",
  refused_credential:
    "has only a credential Cairn refuses (a Claude subscription token or an unmetered Anthropic key).",
  unhealthy: "belongs to a provider whose last probe failed.",
  plan_window_closed: "belongs to a provider whose plan window is spent.",
};

const refuse = (spec: string, reason: ModelRefusalReason) =>
  new ModelRefused({
    message: `Model ${spec} ${REFUSAL_TEXT[reason]} No other model was chosen in its place.`,
    spec,
    reason,
  });

export interface ParsedModelSpec {
  readonly spec: ModelSpec;
  readonly provider: ProviderKind;
  readonly modelId: string;
  readonly level: Option.Option<ThinkingLevel>;
}

const LEVEL_SUFFIX = /:(?<level>off|minimal|low|medium|high|xhigh|max)$/u;

const isProviderKind = Schema.is(ProviderKind);

const isThinkingLevel = Schema.is(ThinkingLevel);

const decodeModelSpec = Schema.decodeOption(ModelSpec);

export const parseModelSpec = Effect.fnUntraced(function* (
  input: string
): Effect.fn.Return<ParsedModelSpec, ModelRefused> {
  if (input.trim().startsWith("@")) {
    return yield* refuse(input, "role_alias");
  }

  const spec = decodeModelSpec(input);

  if (Option.isNone(spec) || !isValidModelSpec(input)) {
    return yield* refuse(input, "malformed");
  }

  const slash = input.indexOf("/");
  const provider = input.slice(0, slash);
  const rest = input.slice(slash + 1);

  if (!isProviderKind(provider)) {
    return yield* refuse(input, "unknown_provider");
  }

  const levelText = LEVEL_SUFFIX.exec(rest)?.groups?.level;
  const level =
    levelText !== undefined && isThinkingLevel(levelText)
      ? Option.some(levelText)
      : Option.none<ThinkingLevel>();

  return {
    spec: spec.value,
    provider,
    modelId: Option.isSome(level) ? rest.replace(LEVEL_SUFFIX, "") : rest,
    level,
  };
});

export interface ResolvedModel {
  readonly parsed: ParsedModelSpec;
  readonly accountId: AccountId;
  readonly descriptor: ProviderDescriptor;
  readonly source: CredentialSource;
  readonly provider: Provider;
  readonly model: Model<Api>;
  readonly models: Models;
}

export class CredentialWriteBack extends Schema.TaggedError<CredentialWriteBack>()(
  "CredentialWriteBack",
  {
    message: Schema.String,
    providerId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export const piCredentialOf = (secret: ProviderSecret): Credential =>
  secret._tag === "ApiKey"
    ? { type: "api_key", key: Redacted.value(secret.key) }
    : {
        type: "oauth",
        access: Redacted.value(secret.accessToken),
        refresh: Redacted.value(secret.refreshToken),
        expires: DateTime.toEpochMillis(secret.expiresAt),
      };

export const secretOfPiCredential = (
  credential: Credential
): Option.Option<ProviderSecret> => {
  if (credential.type === "oauth") {
    return Option.some({
      _tag: "OAuth",
      accessToken: Redacted.make(credential.access),
      refreshToken: Redacted.make(credential.refresh),
      expiresAt: DateTime.makeUnsafe(credential.expires),
    });
  }

  return Option.map(Option.fromUndefinedOr(credential.key), (key) => ({
    _tag: "ApiKey",
    key: Redacted.make(key),
  }));
};

const endpointAuth: ApiKeyAuth = {
  name: "OpenAI-compatible endpoint key",
  resolve: async ({ credential, signal }) => {
    signal.throwIfAborted();

    return await Promise.resolve({
      auth: { apiKey: credential?.key ?? "unused" },
      source: credential?.key === undefined ? "none" : "vault",
    });
  },
};

const ENDPOINT_CONTEXT_WINDOW = 128_000;

const ENDPOINT_MAX_TOKENS = 8192;

const ENDPOINT_EFFORTS = { minimal: "low", xhigh: "high", max: "high" };

const endpointModel = (
  providerId: string,
  baseUrl: string,
  modelId: string
): Model<"openai-completions"> => ({
  id: modelId,
  name: modelId,
  api: "openai-completions",
  provider: providerId,
  baseUrl,
  reasoning: true,
  thinkingLevelMap: ENDPOINT_EFFORTS,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: ENDPOINT_CONTEXT_WINDOW,
  maxTokens: ENDPOINT_MAX_TOKENS,
});

const modelIdsOf = (
  kind: ProviderKind,
  specs: ReadonlyArray<ModelSpec>
): ReadonlyArray<string> => [
  ...new Set(
    specs.flatMap((spec) => {
      const prefix = `${kind}/`;
      return spec.startsWith(prefix)
        ? [spec.slice(prefix.length).replace(LEVEL_SUFFIX, "")]
        : [];
    })
  ),
];

export const endpointProvider = (
  kind: ProviderKind,
  baseUrl: string,
  modelIds: ReadonlyArray<string>
): Provider<"openai-completions"> =>
  createProvider({
    id: descriptorOf(kind).piProviderId,
    name: descriptorOf(kind).label,
    baseUrl,
    auth: { apiKey: endpointAuth },
    models: modelIds.map((modelId) =>
      endpointModel(descriptorOf(kind).piProviderId, baseUrl, modelId)
    ),
    api: openAICompletionsApi(),
  });

const specKey = (parsed: ParsedModelSpec): string =>
  `${parsed.provider}/${parsed.modelId}`;

const enabledKeys = (account: ConnectedProvider): ReadonlySet<string> =>
  new Set(account.enabledModels.map((spec) => spec.replace(LEVEL_SUFFIX, "")));

const windowClosed = (account: ConnectedProvider, now: DateTime.Utc): boolean =>
  account.planWindows.some(
    (window) =>
      window.exhausted &&
      Option.match(window.resetsAt, {
        onNone: () => true,
        onSome: (resetsAt) => DateTime.isLessThan(now, resetsAt),
      })
  );

const envCredential = (
  descriptor: ProviderDescriptor
): Effect.Effect<Option.Option<ProviderSecret>> =>
  Effect.forEach(descriptor.envVars, (name) =>
    Config.option(Config.Redacted(name))
  ).pipe(
    Effect.map((values) =>
      Option.map(Option.firstSomeOf(values), (key): ProviderSecret => ({
        _tag: "ApiKey",
        key,
      }))
    ),
    Effect.orElseSucceed(() => Option.none<ProviderSecret>())
  );

const nextSecretOf = (credential: Credential | undefined) =>
  Option.flatMap(Option.fromUndefinedOr(credential), secretOfPiCredential);

const usable = (
  record: ProviderAccountRecord,
  secret: Option.Option<ProviderSecret>
): Option.Option<ProviderSecret> =>
  Option.filter(secret, (found) =>
    Option.isNone(
      found._tag === "ApiKey"
        ? refuseApiKey(record.account.provider, found.key)
        : refuseOAuth(record.account.provider, found.accessToken)
    )
  );

export class ProviderRegistry extends Context.Service<
  ProviderRegistry,
  {
    readonly descriptors: ReadonlyArray<ProviderDescriptor>;
    check(spec: string): Effect.Effect<ParsedModelSpec, ModelRefused>;
    resolve(spec: string): Effect.Effect<ResolvedModel, ModelRefused>;
    readonly runnable: Effect.Effect<ReadonlyArray<ModelSpec>>;
  }
>()("cairn/harness/providers/ProviderRegistry") {
  static readonly layerNoDeps = Layer.effect(
    ProviderRegistry,
    Effect.gen(function* () {
      const accounts = yield* ProviderAccounts;
      const vault = yield* CredentialVault;
      const host = yield* Effect.serviceOption(HostFallback);
      const extra = yield* ExtraProviders;
      const services = yield* Effect.context();
      const run = Effect.runPromiseWith(services);
      const builtins = safeBuiltinProviders();

      const authContext = guardedAuthContext({
        env: async () => {
          await Promise.resolve(undefined);
        },
        fileExists: async () => await Promise.resolve(false),
      });

      const liveProvider = (
        account: ConnectedProvider
      ): Option.Option<Provider> => {
        const piId = piProviderIdFor(account.provider, account.authKind);
        const injected = extra.find(
          (provider) =>
            provider.id === piId && provider.id !== ANTHROPIC_PROVIDER
        );

        if (injected !== undefined) {
          return Option.some(injected);
        }

        if (isEndpointProvider(account.provider)) {
          return Option.map(
            Option.orElse(
              account.baseUrl,
              () => descriptorOf(account.provider).defaultBaseUrl
            ),
            (baseUrl) =>
              endpointProvider(
                account.provider,
                baseUrl,
                modelIdsOf(account.provider, [
                  ...account.availableModels,
                  ...account.enabledModels,
                ])
              )
          );
        }

        return Option.fromUndefinedOr(
          builtins.find((provider) => provider.id === piId)
        );
      };

      const storedCredential = (
        record: ProviderAccountRecord,
        descriptor: ProviderDescriptor
      ): Effect.Effect<Option.Option<ProviderSecret>> => {
        const { source } = record.account;

        if (source === "env") {
          return envCredential(descriptor);
        }

        if (source === "pi-host") {
          return Option.match(host, {
            onNone: () => Effect.succeedNone,
            onSome: (fallback) =>
              fallback.credential(
                piProviderIdFor(
                  record.account.provider,
                  record.account.authKind
                )
              ),
          });
        }

        return vault.provider(record.accountId);
      };

      const credentialFor = Effect.fnUntraced(function* (
        spec: string,
        record: ProviderAccountRecord,
        descriptor: ProviderDescriptor
      ): Effect.fn.Return<Option.Option<ProviderSecret>, ModelRefused> {
        const secret = yield* storedCredential(record, descriptor);

        if (Option.isNone(secret)) {
          return descriptor.credential === "required"
            ? yield* refuse(spec, "no_credential")
            : secret;
        }

        return Option.isNone(usable(record, secret))
          ? yield* refuse(spec, "refused_credential")
          : secret;
      });

      const storeFor = (
        providerId: string,
        record: ProviderAccountRecord,
        initial: Option.Option<ProviderSecret>
      ): CredentialStore => {
        const persists =
          record.account.source === "vault" ||
          record.account.source === "custom";

        let transient = initial;

        const live = async (
          options?: AuthOperationOptions
        ): Promise<Option.Option<ProviderSecret>> =>
          persists
            ? usable(
                record,
                await run(vault.provider(record.accountId), {
                  signal: options?.signal,
                })
              )
            : await Promise.resolve(transient);

        const read = async (
          id: string,
          options?: AuthOperationOptions
        ): Promise<Credential | undefined> =>
          id === providerId
            ? Option.getOrUndefined(
                Option.map(await live(options), piCredentialOf)
              )
            : undefined;

        return {
          read,
          list: async (options) =>
            Option.match(await live(options), {
              onNone: () => [],
              onSome: (secret) => [
                { providerId, type: piCredentialOf(secret).type },
              ],
            }),
          modify: async (id, fn, options) => {
            if (id !== providerId) {
              return await fn(undefined);
            }

            if (!persists) {
              const next = nextSecretOf(await fn(await read(id, options)));

              transient = Option.orElse(next, () => transient);

              return Option.getOrUndefined(
                Option.map(transient, piCredentialOf)
              );
            }

            const saved = await run(
              vault.modifyProvider(record.accountId, (stored) =>
                Effect.tryPromise({
                  try: async () =>
                    await fn(
                      Option.getOrUndefined(
                        Option.map(usable(record, stored), piCredentialOf)
                      )
                    ),
                  catch: (cause) =>
                    new CredentialWriteBack({
                      message: `ProviderRegistry could not refresh the ${providerId} credential. The stored credential is unchanged.`,
                      providerId,
                      cause,
                    }),
                }).pipe(Effect.map(nextSecretOf))
              ),
              { signal: options?.signal }
            );

            return Option.getOrUndefined(
              Option.map(usable(record, saved), piCredentialOf)
            );
          },
          delete: async () => {
            await Promise.reject(
              new Error(
                `ProviderRegistry does not delete the ${providerId} credential; disconnect the account in Settings.`
              )
            );
          },
        };
      };

      const resolveAccount = Effect.fnUntraced(function* (
        parsed: ParsedModelSpec,
        record: ProviderAccountRecord
      ): Effect.fn.Return<ResolvedModel, ModelRefused> {
        const { account } = record;
        const input = parsed.spec;
        const descriptor = descriptorOf(account.provider);
        const provider = liveProvider(account);

        if (Option.isNone(provider)) {
          return yield* refuse(input, "not_in_catalog");
        }

        const model = provider.value
          .getModels()
          .find((candidate) => candidate.id === parsed.modelId);

        if (model === undefined) {
          return yield* refuse(input, "not_in_catalog");
        }

        const enabled = enabledKeys(account);

        if (enabled.size > 0 && !enabled.has(specKey(parsed))) {
          return yield* refuse(input, "not_enabled");
        }

        if (account.health === "failing") {
          return yield* refuse(input, "unhealthy");
        }

        if (windowClosed(account, yield* DateTime.now)) {
          return yield* refuse(input, "plan_window_closed");
        }

        const secret = yield* credentialFor(input, record, descriptor);

        const models = createModels({
          credentials: storeFor(provider.value.id, record, secret),
          authContext,
        });

        models.setProvider(provider.value);

        return {
          parsed,
          accountId: record.accountId,
          descriptor,
          source: account.source,
          provider: provider.value,
          model,
          models,
        };
      });

      const resolve = Effect.fn("ProviderRegistry.resolve")(function* (
        spec: string
      ): Effect.fn.Return<ResolvedModel, ModelRefused> {
        const parsed = yield* parseModelSpec(spec);
        const candidates = (yield* accounts.connected).filter(
          (record) => record.account.provider === parsed.provider
        );

        const [first, ...others] = candidates;

        if (first === undefined) {
          return yield* refuse(spec, "no_account");
        }

        const firstTry = yield* Effect.result(resolveAccount(parsed, first));

        if (Result.isSuccess(firstTry)) {
          return firstTry.success;
        }

        for (const record of others) {
          const next = yield* Effect.result(resolveAccount(parsed, record));

          if (Result.isSuccess(next)) {
            return next.success;
          }
        }

        return yield* firstTry.failure;
      });

      const runnable = Effect.gen(function* () {
        const connected = yield* accounts.connected;

        const specs = connected.flatMap((record) =>
          Option.match(liveProvider(record.account), {
            onNone: () => [],
            onSome: (provider) =>
              provider
                .getModels()
                .map((model) => `${record.account.provider}/${model.id}`),
          })
        );

        const checked = yield* Effect.forEach([...new Set(specs)], (spec) =>
          Effect.option(resolve(spec)).pipe(
            Effect.map((found) => Option.map(found, (one) => one.parsed.spec))
          )
        );

        return checked.flatMap((found) =>
          Option.match(found, { onNone: () => [], onSome: (spec) => [spec] })
        );
      });

      return ProviderRegistry.of({
        descriptors: PROVIDER_DESCRIPTORS,
        check: (spec) =>
          Effect.map(resolve(spec), (resolved) => resolved.parsed),
        resolve,
        runnable,
      });
    })
  );

  static readonly modelCatalog = Layer.effect(
    ModelCatalogPort,
    Effect.gen(function* () {
      const registry = yield* ProviderRegistry;

      return ModelCatalogPort.of({
        check: (spec) =>
          registry.check(spec).pipe(
            Effect.map((): ModelAvailability => ({ _tag: "Runnable" })),
            Effect.catchTag("ModelRefused", (refused) =>
              Effect.succeed<ModelAvailability>({
                _tag: "Unavailable",
                reason: UNAVAILABLE_REASON[refused.reason],
              })
            )
          ),
      });
    })
  );
}
