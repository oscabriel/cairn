import path from "node:path";

import type {
  ModelCatalog,
  ModelDefaults,
  ModelListing,
  ModelRef,
  ProviderStatus,
  ThinkingLevel,
} from "@cairn/protocol/Models";
import type {
  Api,
  AssistantMessage,
  Context as ModelContext,
  Model,
  Models,
  Provider,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import type * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { errorText } from "../brain/Durable.ts";
import { ModelCallError, ModelSource } from "../brain/ModelSource.ts";
import {
  ANTHROPIC_PROVIDER,
  guardedAnthropicProvider,
  isRefusedProvider,
  refusedProviderMessage,
  stripAnthropicEnvironment,
} from "./AnthropicGuard.ts";
import type { CredentialEntry, CredentialRefusal } from "./CredentialStore.ts";
import {
  CairnCredentialStore,
  CODEX_PROVIDER,
  OAUTH_PROVIDERS,
} from "./CredentialStore.ts";
import { BRIDGE_PROVIDER, HarnessSettings } from "./HarnessSettings.ts";
import { OAuthStore } from "./OAuthStore.ts";
import type { PiDefaults } from "./PiConfig.ts";
import { PiConfig } from "./PiConfig.ts";
import { guardModels } from "./StreamGuard.ts";

export class ModelRuntimeError extends Schema.TaggedError<ModelRuntimeError>()(
  "ModelRuntimeError",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "PiModelSource.create",
      "PiModelSource.catalog",
      "PiModelSource.providers",
    ]),
    cause: Schema.Defect(),
  }
) {}

export class ExtraProviders extends Context.Reference<ReadonlyArray<Provider>>(
  "cairn/server/models/PiModelSource/ExtraProviders",
  { defaultValue: () => [] }
) {}

export const PI_DEFAULT_THINKING: ThinkingLevel = "medium";

export const NO_MODEL_DEFAULTS: ModelDefaults = {
  model: { provider: BRIDGE_PROVIDER, modelId: "claude-opus-5-5" },
  thinkingLevel: PI_DEFAULT_THINKING,
};

const MODEL_REFRESH_TIMEOUT_MS = 3000;

export interface CatalogOptions {
  readonly bridgeEnabled: boolean;
}

export const thinkingLevelsOf = (
  model: Model<Api>
): ReadonlyArray<ThinkingLevel> =>
  model.reasoning ? getSupportedThinkingLevels(model) : [];

export const listingOf = (
  model: Model<Api>,
  available: boolean
): ModelListing => ({
  provider: model.provider,
  modelId: model.id,
  name: model.name.slice(0, 4096),
  thinkingLevels: thinkingLevelsOf(model),
  acceptsImages: model.input.includes("image"),
  contextWindow:
    Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0
      ? Option.some(model.contextWindow)
      : Option.none(),
  available,
});

const modelKey = (model: Model<Api>): string => `${model.provider}/${model.id}`;

export const listing = (
  input: {
    readonly available: ReadonlyArray<Model<Api>>;
    readonly extra: ReadonlyArray<Model<Api>>;
  },
  options: CatalogOptions
): ReadonlyArray<ModelListing> => {
  const availableKeys = new Set(input.available.map(modelKey));
  const seen = new Set<string>();
  const out: Array<ModelListing> = [];

  for (const model of [...input.available, ...input.extra]) {
    const id = modelKey(model);

    const hidden =
      isRefusedProvider(model.provider) ||
      (!options.bridgeEnabled && model.provider === BRIDGE_PROVIDER);

    if (!seen.has(id) && !hidden) {
      seen.add(id);
      out.push(listingOf(model, availableKeys.has(id)));
    }
  }

  return out;
};

export const clampThinking = (
  model: Model<Api>,
  wanted: ThinkingLevel
): ThinkingLevel => clampThinkingLevel(model, wanted);

export const defaultsOf = (
  listed: ReadonlyArray<ModelListing>,
  pi: PiDefaults,
  lookup: (ref: ModelRef) => Option.Option<Model<Api>>
): ModelDefaults => {
  const wanted = Option.getOrElse(pi.thinkingLevel, () => PI_DEFAULT_THINKING);
  const usable = listed.filter((model) => model.available);
  const piModel = Option.all({ provider: pi.provider, modelId: pi.model });

  const chosen = Option.orElse(
    Option.flatMap(piModel, (ref) =>
      Option.fromNullishOr(
        usable.find(
          (model) =>
            model.provider === ref.provider && model.modelId === ref.modelId
        )
      )
    ),
    () => Option.fromNullishOr(usable[0])
  ).pipe(
    Option.map((model): ModelRef => ({
      provider: model.provider,
      modelId: model.modelId,
    }))
  );

  return Option.match(chosen, {
    onNone: () => ({
      model: Option.getOrElse(piModel, () => NO_MODEL_DEFAULTS.model),
      thinkingLevel: wanted,
    }),
    onSome: (model) => ({
      model,
      thinkingLevel: Option.match(lookup(model), {
        onNone: () => wanted,
        onSome: (found) => clampThinking(found, wanted),
      }),
    }),
  });
};

const providerName = (models: Models, id: string): string =>
  (models.getProvider(id)?.name ?? id).slice(0, 4096);

const signInName = (provider: string): string =>
  provider === CODEX_PROVIDER ? "Codex" : provider;

const REFUSAL_STATUS: Record<
  CredentialRefusal,
  {
    readonly state: ProviderStatus["state"];
    readonly detail: (provider: string) => string;
  }
> = {
  hidden_provider: {
    state: "missing",
    detail: (provider) => `Cairn does not read pi's ${provider} credential.`,
  },
  signed_out: {
    state: "missing",
    detail: (provider) =>
      `Not signed in. Sign in to ${signInName(provider)} from Settings; Cairn does not use pi's login for it.`,
  },
  not_holder: {
    state: "missing",
    detail: (provider) =>
      `This brain does not hold Cairn's ${signInName(provider)} sign-in; only the deployed brain does.`,
  },
  oauth_unavailable: {
    state: "missing",
    detail: (provider) =>
      `This brain could not set up Cairn's OAuth store when it started, so it keeps no ${signInName(provider)} sign-in. Check that flock is installed and that the state and data directories are writable and owned by you, then restart the brain.`,
  },
  oauth: {
    state: "refused",
    detail: (provider) =>
      `pi's ${provider} login is an OAuth credential, which Cairn does not use. Add an API key in pi to use this provider.`,
  },
  not_literal: {
    state: "refused",
    detail: (provider) =>
      `pi's ${provider} key is a command or variable template. Cairn reads literal keys only.`,
  },
  subscription_token: {
    state: "refused",
    detail: (provider) =>
      `pi's ${provider} key is a Claude subscription token, which Cairn never sends.`,
  },
  malformed: {
    state: "unknown",
    detail: (provider) =>
      `pi's auth.json entry for ${provider} is not a credential Cairn understands.`,
  },
};

const entryStatus = (
  models: Models,
  entry: CredentialEntry,
  availableProviders: ReadonlySet<string>
): ProviderStatus => {
  const { provider } = entry;
  const name = providerName(models, provider);

  if (isRefusedProvider(provider)) {
    return {
      provider,
      name,
      credential: "none",
      state: "refused",
      detail: Option.some(refusedProviderMessage(provider)),
    };
  }

  return Option.match(entry.refusal, {
    onNone: (): ProviderStatus =>
      availableProviders.has(provider)
        ? {
            provider,
            name,
            credential: entry.type === "oauth" ? "subscription" : "api-key",
            state: "ready",
            detail: Option.none(),
          }
        : {
            provider,
            name,
            credential: entry.type === "oauth" ? "subscription" : "api-key",
            state: "unknown",
            detail: Option.some(
              entry.type === "oauth"
                ? `${signInName(provider)} is signed in, but the provider offers no model with the sign-in.`
                : `pi's auth.json has a key for ${provider}, but the provider offers no model with it.`
            ),
          },
    onSome: (refusal): ProviderStatus => ({
      provider,
      name,
      credential: "none",
      state: REFUSAL_STATUS[refusal].state,
      detail: Option.some(REFUSAL_STATUS[refusal].detail(provider)),
    }),
  });
};

interface CatalogSource {
  readonly models: Models;
  readonly extraProviderIds: ReadonlyArray<string>;
  readonly piDefaults: () => PiDefaults;
  readonly credentialEntries: () => Promise<ReadonlyArray<CredentialEntry>>;
}

const availableModels = (models: Models) =>
  Effect.tryPromise({
    try: async (signal) => {
      const perProvider = await Promise.all(
        models
          .getProviders()
          .map(
            async (provider) =>
              await models.getAvailable(provider.id, { signal })
          )
      );

      return perProvider.flat();
    },
    catch: (cause) =>
      new ModelRuntimeError({
        message: `PiModelSource could not read which models are available: ${errorText(cause)}. Retry; if it persists, check the brain's log.`,
        operation: "PiModelSource.catalog",
        cause,
      }),
  });

const providerStatuses = (
  source: CatalogSource,
  available: ReadonlyArray<Model<Api>>,
  entries: ReadonlyArray<CredentialEntry>
): ReadonlyArray<ProviderStatus> => {
  const { models } = source;
  const availableProviders = new Set(available.map((model) => model.provider));
  const statuses = new Map<string, ProviderStatus>();

  for (const provider of availableProviders) {
    statuses.set(provider, {
      provider,
      name: providerName(models, provider),
      credential:
        provider === BRIDGE_PROVIDER || OAUTH_PROVIDERS.has(provider)
          ? "subscription"
          : "api-key",
      state: "ready",
      detail: Option.none(),
    });
  }

  for (const id of source.extraProviderIds) {
    if (!statuses.has(id)) {
      const name = providerName(models, id);

      statuses.set(id, {
        provider: id,
        name,
        credential: "none",
        state: "missing",
        detail: Option.some(`${name} is not signed in on this machine.`),
      });
    }
  }

  for (const entry of entries) {
    if (!statuses.has(entry.provider) || Option.isSome(entry.refusal)) {
      statuses.set(
        entry.provider,
        entryStatus(models, entry, availableProviders)
      );
    }
  }

  statuses.set(ANTHROPIC_PROVIDER, {
    provider: ANTHROPIC_PROVIDER,
    name: providerName(models, ANTHROPIC_PROVIDER),
    credential: "none",
    state: "refused",
    detail: Option.some(refusedProviderMessage(ANTHROPIC_PROVIDER)),
  });

  return [...statuses.values()];
};

const makeCatalog = (source: CatalogSource) => {
  const { models } = source;

  const lookup = (ref: ModelRef) =>
    Option.fromNullishOr(models.getModel(ref.provider, ref.modelId));

  const catalog = Effect.fn("PiModelSource.catalog")(function* (
    options: CatalogOptions
  ) {
    const available = yield* availableModels(models);

    const listed = listing(
      {
        available,
        extra: source.extraProviderIds.flatMap((id) => models.getModels(id)),
      },
      options
    );

    const result: ModelCatalog = {
      models: listed,
      defaults: defaultsOf(listed, source.piDefaults(), lookup),
    };

    return result;
  });

  const providers = Effect.gen(function* () {
    const available = yield* availableModels(models);

    const entries = yield* Effect.tryPromise({
      try: async () => await source.credentialEntries(),
      catch: (cause) =>
        new ModelRuntimeError({
          message: `PiModelSource could not read pi's auth.json: ${errorText(cause)}. Check the file's permissions, then retry.`,
          operation: "PiModelSource.providers",
          cause,
        }),
    });

    return providerStatuses(source, available, entries);
  }).pipe(Effect.withSpan("PiModelSource.providers"));

  return { catalog, providers };
};

const completeSimpleOn = (models: Models) =>
  Effect.fn("ModelSource.completeSimple")(function* (
    model: ModelRef,
    context: ModelContext,
    options: SimpleStreamOptions
  ) {
    const found = Option.filter(
      Option.fromNullishOr(models.getModel(model.provider, model.modelId)),
      (candidate) => !isRefusedProvider(candidate.provider)
    );

    if (Option.isNone(found)) {
      return yield* new ModelCallError({
        message: `The model ${model.provider}/${model.modelId} is not offered here. Pick another model.`,
        provider: model.provider,
        modelId: model.modelId,
        reason: "unknown_model",
      });
    }

    const answer: AssistantMessage = yield* Effect.tryPromise({
      try: async (signal) =>
        await models.completeSimple(found.value, context, {
          ...options,
          signal,
        }),
      catch: (cause) =>
        new ModelCallError({
          message: `The request to ${model.provider}/${model.modelId} failed: ${errorText(cause)}`,
          provider: model.provider,
          modelId: model.modelId,
          reason: "request_failed",
        }),
    });

    if (answer.stopReason === "error" || answer.stopReason === "aborted") {
      return yield* new ModelCallError({
        message: `The request to ${model.provider}/${model.modelId} failed: ${answer.errorMessage ?? answer.stopReason}`,
        provider: model.provider,
        modelId: model.modelId,
        reason: "request_failed",
      });
    }

    return answer;
  });

const createRuntime = (credentials: CairnCredentialStore) =>
  Effect.tryPromise({
    try: async () => {
      const agent: typeof PiCodingAgent =
        await import("@earendil-works/pi-coding-agent");

      return await agent.ModelRuntime.create({
        credentials,
        modelsPath: null,
        modelsStore: new InMemoryModelsStore(),
        allowModelNetwork: true,
        modelRefreshTimeoutMs: MODEL_REFRESH_TIMEOUT_MS,
      });
    },
    catch: (cause) =>
      new ModelRuntimeError({
        message: `PiModelSource could not create pi's model runtime: ${errorText(cause)}. Reinstall the brain's dependencies, then restart.`,
        operation: "PiModelSource.create",
        cause,
      }),
  });

export class PiModelSource extends Context.Service<
  PiModelSource,
  {
    catalog(
      options: CatalogOptions
    ): Effect.Effect<ModelCatalog, ModelRuntimeError>;
    readonly providers: Effect.Effect<
      ReadonlyArray<ProviderStatus>,
      ModelRuntimeError
    >;
  }
>()("cairn/server/models/PiModelSource") {
  static readonly layerFromModelSource = Layer.effect(
    PiModelSource,
    Effect.gen(function* () {
      const source = yield* ModelSource;

      return PiModelSource.of(
        makeCatalog({
          models: source.models(),
          extraProviderIds: [],
          piDefaults: () => ({
            provider: Option.none(),
            model: Option.none(),
            thinkingLevel: Option.none(),
          }),
          credentialEntries: async () => await Promise.resolve([]),
        })
      );
    })
  );

  static readonly layerNoDeps = Layer.effectContext(
    Effect.gen(function* () {
      const pi = yield* PiConfig;
      const harness = yield* HarnessSettings;
      const extra = yield* ExtraProviders;

      const stripped = yield* stripAnthropicEnvironment(process.env);

      if (stripped.length > 0) {
        yield* Effect.logWarning("anthropic auth variables removed").pipe(
          Effect.annotateLogs({
            event: "anthropic_env_stripped",
            names: stripped.join(" "),
          })
        );
      }

      const oauth = yield* Effect.serviceOption(OAuthStore);

      const credentials = new CairnCredentialStore(
        path.join(pi.agentDir, "auth.json"),
        Option.map(oauth, (store) => store.source)
      );

      const runtime = yield* createRuntime(credentials);

      runtime.registerNativeProvider(guardedAnthropicProvider());

      for (const provider of extra) {
        runtime.registerNativeProvider(provider);
      }

      const bridgeModelIds = () =>
        runtime.getModels(BRIDGE_PROVIDER).map((model) => model.id);

      const catalog = makeCatalog({
        models: runtime,
        extraProviderIds: extra.map((provider) => provider.id),
        piDefaults: () => pi.current().defaults,
        credentialEntries: async () => await credentials.entries(),
      });

      const guarded = guardModels(runtime);

      return Context.make(PiModelSource, PiModelSource.of(catalog)).pipe(
        Context.add(
          ModelSource,
          ModelSource.of({
            models: () => guarded,
            settings: () => harness.settings(bridgeModelIds()),
            completeSimple: completeSimpleOn(guarded),
          })
        )
      );
    })
  );

  static readonly layer = PiModelSource.layerNoDeps.pipe(
    Layer.provide(HarnessSettings.layerNoDeps),
    Layer.provide(PiConfig.layer)
  );
}
