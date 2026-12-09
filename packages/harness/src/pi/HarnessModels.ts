import { ThinkingLevel } from "@cairn/domain/Types";
import type { ModelSpec } from "@cairn/domain/Types";
import type { Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { ProviderRegistry } from "../providers/ProviderRegistry.ts";

export class ModelUnresolved extends Schema.TaggedError<ModelUnresolved>()(
  "ModelUnresolved",
  {
    spec: Schema.String,
    reason: Schema.String,
    message: Schema.String,
  }
) {}

const SPEC_PATTERN =
  /^(?<provider>[^/]+)\/(?<model>.+?)(?::(?:off|minimal|low|medium|high|xhigh|max))?$/u;

export const modelRefOfSpec = (spec: string): Option.Option<ModelRef> =>
  Option.flatMap(
    Option.fromNullishOr(SPEC_PATTERN.exec(spec)?.groups),
    (groups) =>
      groups.provider === undefined || groups.model === undefined
        ? Option.none()
        : Option.some({ provider: groups.provider, modelId: groups.model })
  );

const LEVEL_PATTERN = /:(?<level>off|minimal|low|medium|high|xhigh|max)$/u;

const isThinkingLevel = Schema.is(ThinkingLevel);

export const thinkingLevelOfSpec = (
  spec: string
): Option.Option<ThinkingLevel> =>
  Option.filter(
    Option.fromNullishOr(LEVEL_PATTERN.exec(spec)?.groups?.level),
    isThinkingLevel
  );

const gathered = async <A>(
  all: ReadonlyArray<Models>,
  read: (models: Models) => Promise<ReadonlyArray<A>>
): Promise<ReadonlyArray<A>> => {
  const pages = await Promise.all(all.map(read));

  return pages.flat();
};

export const routingModels = (
  routes: ReadonlyMap<string, Models>,
  fallback: Models
): Models => {
  const route = (provider: string): Models => routes.get(provider) ?? fallback;
  const every = (): ReadonlyArray<Models> => [...routes.values()];

  return {
    getProviders: () => every().flatMap((models) => models.getProviders()),
    getProvider: (id) => route(id).getProvider(id),
    getModels: (provider) =>
      provider === undefined
        ? every().flatMap((models) => models.getModels())
        : route(provider).getModels(provider),
    getModel: (provider, id) => route(provider).getModel(provider, id),
    getModelsOfType: (type, provider) =>
      provider === undefined
        ? every().flatMap((models) => models.getModelsOfType(type))
        : route(provider).getModelsOfType(type, provider),
    getModelOfType: (type, provider, id) =>
      route(provider).getModelOfType(type, provider, id),
    getAllModels: (provider) =>
      provider === undefined
        ? every().flatMap((models) => models.getAllModels())
        : route(provider).getAllModels(provider),
    refresh: async (options) => await fallback.refresh(options),
    checkAuth: async (providerId, options) =>
      await route(providerId).checkAuth(providerId, options),
    getAvailable: async (providerId, options) =>
      providerId === undefined
        ? await gathered(every(), async (models) => await models.getAvailable())
        : await route(providerId).getAvailable(providerId, options),
    getAvailableOfType: async (type, providerId, options) =>
      providerId === undefined
        ? await gathered(
            every(),
            async (models) => await models.getAvailableOfType(type)
          )
        : await route(providerId).getAvailableOfType(type, providerId, options),
    getAllAvailable: async (providerId, options) =>
      providerId === undefined
        ? await gathered(
            every(),
            async (models) => await models.getAllAvailable()
          )
        : await route(providerId).getAllAvailable(providerId, options),
    getAuth: async (target, overrides) =>
      typeof target === "string"
        ? await route(target).getAuth(target, overrides)
        : await route(target.provider).getAuth(target, overrides),
    login: async (providerId, type, interaction, options) =>
      await route(providerId).login(providerId, type, interaction, options),
    logout: async (providerId, options) => {
      await route(providerId).logout(providerId, options);
    },
    stream: (model, context, options) =>
      route(model.provider).stream(model, context, options),
    complete: async (model, context, options) =>
      await route(model.provider).complete(model, context, options),
    streamSimple: (model, context, options) =>
      route(model.provider).streamSimple(model, context, options),
    completeSimple: async (model, context, options) =>
      await route(model.provider).completeSimple(model, context, options),
    streamDeferred: (model, handle, options) =>
      route(model.provider).streamDeferred(model, handle, options),
    fetchDeferred: async (model, handle, options) =>
      await route(model.provider).fetchDeferred(model, handle, options),
    cancelDeferred: async (model, handle, options) => {
      await route(model.provider).cancelDeferred(model, handle, options);
    },
    generateImages: async (model, context, options) =>
      await route(model.provider).generateImages(model, context, options),
    classify: async (model, context, options) =>
      await route(model.provider).classify(model, context, options),
  };
};

export class HarnessModels extends Context.Service<
  HarnessModels,
  {
    current(): Models;
    modelRef(spec: ModelSpec): Effect.Effect<ModelRef, ModelUnresolved>;
    readonly prime: Effect.Effect<void>;
  }
>()("cairn/harness/pi/HarnessModels") {
  static readonly layerStatic = (models: Models) =>
    Layer.succeed(
      HarnessModels,
      HarnessModels.of({
        current: () => models,
        prime: Effect.void,
        modelRef: (spec) =>
          Option.match(modelRefOfSpec(spec), {
            onNone: () =>
              Effect.fail(
                new ModelUnresolved({
                  spec,
                  reason: "malformed",
                  message: `Model spec ${spec} is not provider/modelId. Name a model as provider/modelId.`,
                })
              ),
            onSome: (ref) =>
              models.getModel(ref.provider, ref.modelId) === undefined
                ? Effect.fail(
                    new ModelUnresolved({
                      spec,
                      reason: "not_in_catalog",
                      message: `Model ${spec} is not in the harness catalog. Pick a model the catalog lists.`,
                    })
                  )
                : Effect.succeed(ref),
          }),
      })
    );

  static readonly layerProviderRegistry = Layer.effect(
    HarnessModels,
    Effect.gen(function* () {
      const registry = yield* ProviderRegistry;
      const routes = new Map<string, Models>();
      const models = routingModels(routes, createModels());

      const modelRef = Effect.fn("HarnessModels.modelRef")(
        function* (spec: ModelSpec) {
          const resolved = yield* registry.resolve(spec);

          routes.set(resolved.provider.id, resolved.models);

          return {
            provider: resolved.provider.id,
            modelId: resolved.model.id,
          };
        },
        Effect.mapError(
          (refused) =>
            new ModelUnresolved({
              spec: refused.spec,
              reason: refused.reason,
              message: refused.message,
            })
        )
      );

      const prime = Effect.gen(function* () {
        const firstOfProvider = new Map<string, ModelSpec>();

        for (const spec of yield* registry.runnable) {
          const provider = Option.map(
            modelRefOfSpec(spec),
            (ref) => ref.provider
          );

          if (Option.isSome(provider) && !firstOfProvider.has(provider.value)) {
            firstOfProvider.set(provider.value, spec);
          }
        }

        yield* Effect.forEach(
          firstOfProvider.values(),
          (spec) => Effect.ignore(modelRef(spec)),
          { discard: true }
        );
      }).pipe(Effect.withSpan("HarnessModels.prime"));

      return HarnessModels.of({ current: () => models, modelRef, prime });
    })
  );
}
