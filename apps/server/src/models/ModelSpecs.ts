import type { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import type {
  ModelCheck,
  ModelCheckFailure,
  ModelUnready,
  ResolvedModel,
} from "@cairn/protocol/ModelSpecs";
import {
  ModelCheck as ModelCheckSchema,
  ModelSpec,
} from "@cairn/protocol/ModelSpecs";
import type { Api, Model } from "@earendil-works/pi-ai";
import { Clock, Context, Effect, Layer, Option, Result, Schema } from "effect";

import { ModelSource } from "../brain/ModelSource.ts";
import { BridgeProvider } from "./BridgeProvider.ts";
import { ModelHealth, UNSTATED_LIMIT_MS } from "./ModelHealth.ts";
import type { HealthState } from "./ModelHealth.ts";
import { ModelPrice, priceLabel, priceOf } from "./ModelPrice.ts";
import {
  clampThinking,
  PiModelSource,
  thinkingLevelsOf,
} from "./PiModelSource.ts";
import { SettingsStore } from "./SettingsStore.ts";

const LEVELS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const isThinkingLevel = (word: string): word is ThinkingLevel =>
  LEVELS.has(word);

const BRIDGE_PROVIDER = "claude-bridge";

export const modelText = (model: ModelRef): string =>
  `${model.provider}/${model.modelId}`;

export const specOf = (
  model: ModelRef,
  level: Option.Option<ThinkingLevel>
): string =>
  Option.match(level, {
    onNone: () => modelText(model),
    onSome: (found) => `${modelText(model)}:${found}`,
  });

export interface ParsedSpec {
  readonly spec: ModelSpec;
  readonly model: ModelRef;
  readonly level: Option.Option<ThinkingLevel>;
}

const decodeSpec = Schema.decodeOption(ModelSpec);

export const parseModelSpec = (text: string): Option.Option<ParsedSpec> =>
  Option.flatMap(decodeSpec(text.trim()), (spec) => {
    const colon = spec.lastIndexOf(":");
    const tail = colon === -1 ? "" : spec.slice(colon + 1);

    const [head, level] = isThinkingLevel(tail)
      ? [spec.slice(0, colon), Option.some(tail)]
      : [spec, Option.none<ThinkingLevel>()];

    const slash = head.indexOf("/");
    const provider = head.slice(0, slash);
    const modelId = head.slice(slash + 1);

    return slash <= 0 || modelId === ""
      ? Option.none()
      : Option.some({ spec, model: { provider, modelId }, level });
  });

export const modelOfSpec = (text: string): Option.Option<ModelRef> =>
  Option.map(parseModelSpec(text), (parsed) => parsed.model);

export interface ModelWorld {
  readonly catalog: (model: ModelRef) => Option.Option<Model<Api>>;
  readonly offered: ReadonlyArray<Model<Api>>;
  readonly available: (model: ModelRef) => boolean;
  readonly health: (provider: string) => HealthState;
  readonly planLimited: (model: ModelRef) => boolean;
}

export type Unresolved = Extract<
  ModelCheck["resolution"],
  { readonly _tag: "Unresolved" }
>;

const Resolution = ModelCheckSchema.fields.resolution.pipe(
  Schema.toTaggedUnion("_tag")
);

const unresolved = (reason: ModelCheckFailure): Unresolved =>
  Resolution.cases.Unresolved.make({ reason });

export const unreadyOf = (
  world: ModelWorld,
  model: ModelRef
): Option.Option<ModelUnready> => {
  if (Option.isNone(world.catalog(model))) {
    return Option.some("unknown_model");
  }

  if (!world.available(model)) {
    return Option.some("missing_credential");
  }

  const health = world.health(model.provider);

  if (health === "failing") {
    return Option.some("failing");
  }

  return health === "limited" || world.planLimited(model)
    ? Option.some("limited")
    : Option.none();
};

const resolvedOn = (
  world: ModelWorld,
  spec: ModelSpec,
  model: ModelRef,
  level: Option.Option<ThinkingLevel>
): ResolvedModel => {
  const entry = world.catalog(model);

  const thinkingLevel = Option.map(level, (wanted) =>
    Option.match(entry, {
      onNone: () => wanted,
      onSome: (found) => clampThinking(found, wanted),
    })
  );

  return {
    spec,
    model: { provider: model.provider, modelId: model.modelId },
    thinkingLevel: Option.getOrNull(thinkingLevel),
    priced: ModelPrice.$is("Priced")(priceOf(model, world.catalog)),
  };
};

export const resolveIn = (
  world: ModelWorld,
  text: string
): Result.Result<ResolvedModel, Unresolved> => {
  const parsed = parseModelSpec(text);

  if (Option.isNone(parsed)) {
    return Result.fail(unresolved("invalid_spec"));
  }

  const { spec, model, level } = parsed.value;

  return Option.match(unreadyOf(world, model), {
    onNone: () => Result.succeed(resolvedOn(world, spec, model, level)),
    onSome: (reason) => Result.fail(unresolved(reason)),
  });
};

export const checkIn = (
  world: ModelWorld,
  specs: ReadonlyArray<string>
): ReadonlyArray<ModelCheck> =>
  specs.map((text): ModelCheck => ({
    spec: text.trim() === "" ? "(empty)" : text.trim(),
    resolution: Result.match(resolveIn(world, text), {
      onFailure: (failure): ModelCheck["resolution"] => failure,
      onSuccess: (resolved): ModelCheck["resolution"] =>
        Resolution.cases.Resolved.make({ resolved }),
    }),
  }));

export const FAILURE_WORDS: Readonly<Record<ModelCheckFailure, string>> = {
  invalid_spec: "it is not provider/modelId[:level]",
  unknown_model: "it is not in the model catalog",
  missing_credential: "its provider has no usable credential",
  limited: "its plan limit is reached",
  failing: "its provider is failing",
};

export interface ModelsCaller {
  readonly model: Option.Option<ModelRef>;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
}

export interface ListedModel {
  readonly model: ModelRef;
  readonly label: Option.Option<string>;
  readonly levels: ReadonlyArray<ThinkingLevel>;
  readonly price: string;
  readonly own: boolean;
}

export interface ProviderModels {
  readonly provider: string;
  readonly unready: Option.Option<ModelUnready>;
  readonly models: ReadonlyArray<ListedModel>;
  readonly omitted: number;
}

export interface ModelListing {
  readonly caller: ModelsCaller;
  readonly providers: ReadonlyArray<ProviderModels>;
  readonly search: ReadonlyArray<string>;
}

export const LISTED_MODEL_LIMIT = 8;

const searchTextOf = (model: Model<Api>) =>
  `${model.provider}/${model.id} ${model.name}`.toLowerCase();

interface ProviderCut {
  readonly listed: ReadonlyArray<Model<Api>>;
  readonly omitted: number;
}

const listProvider = (
  models: ReadonlyArray<Model<Api>>,
  modelTerms: ReadonlyArray<string>,
  isOwn: (model: Model<Api>) => boolean
): ProviderCut => {
  if (modelTerms.length > 0) {
    const matches = models.filter((model) =>
      modelTerms.every((term) => searchTextOf(model).includes(term))
    );

    const listed = matches.slice(0, LISTED_MODEL_LIMIT);

    return { listed, omitted: matches.length - listed.length };
  }

  const shown = new Set(models.slice(0, LISTED_MODEL_LIMIT));
  const listed = models.filter((model) => shown.has(model) || isOwn(model));

  return { listed, omitted: models.length - listed.length };
};

const unreadyProvider = (health: HealthState): Option.Option<ModelUnready> => {
  if (health === "failing") {
    return Option.some("failing");
  }

  return health === "limited" ? Option.some("limited") : Option.none();
};

const listedOf = (
  world: ModelWorld,
  model: Model<Api>,
  own: boolean
): ListedModel => {
  const ref = { provider: model.provider, modelId: model.id };

  return {
    model: ref,
    label:
      model.name.toLowerCase() === model.id.toLowerCase()
        ? Option.none()
        : Option.some(model.name),
    levels: thinkingLevelsOf(model),
    price: priceLabel(priceOf(ref, world.catalog)),
    own,
  };
};

export const listIn = (
  world: ModelWorld,
  caller: ModelsCaller,
  search: Option.Option<string>
): ModelListing => {
  const terms = Option.match(search, {
    onNone: () => [],
    onSome: (text) => text.toLowerCase().split(/\s+/u).filter(Boolean),
  });

  const isOwn = (model: Model<Api>) =>
    Option.exists(
      caller.model,
      (own) => own.provider === model.provider && own.modelId === model.id
    );

  const byProvider = new Map<string, Array<Model<Api>>>();

  for (const model of world.offered) {
    const models = byProvider.get(model.provider) ?? [];

    models.push(model);
    byProvider.set(model.provider, models);
  }

  const ids = new Set([...byProvider.keys()].map((id) => id.toLowerCase()));
  const providerTerms = terms.filter((term) => ids.has(term));
  const modelTerms = terms.filter((term) => !ids.has(term));

  const providers = [...byProvider].flatMap(
    ([provider, models]): Array<ProviderModels> => {
      if (
        providerTerms.length > 0 &&
        !providerTerms.includes(provider.toLowerCase())
      ) {
        return [];
      }

      const { listed, omitted } = listProvider(models, modelTerms, isOwn);

      if (modelTerms.length > 0 && listed.length === 0) {
        return [];
      }

      return [
        {
          provider,
          unready: unreadyProvider(world.health(provider)),
          models: listed.map((model) => listedOf(world, model, isOwn(model))),
          omitted,
        },
      ];
    }
  );

  return { caller, providers, search: terms };
};

const levelsText = (levels: ReadonlyArray<ThinkingLevel>) => {
  const [first] = levels;
  const last = levels.at(-1);

  if (first === undefined || last === undefined) {
    return "no thinking levels";
  }

  return first === last ? `level ${first}` : `levels ${levels.join(", ")}`;
};

export const modelsText = (listing: ModelListing): string => {
  const own = Option.match(listing.caller.model, {
    onNone: () =>
      "You run on no model Cairn can name. Name a model where a tool takes one.",
    onSome: (model) =>
      `You run on ${specOf(model, listing.caller.thinkingLevel)}. A child that names no model runs on that too.`,
  });

  const sections = listing.providers.map((provider) => {
    const head = Option.match(provider.unready, {
      onNone: () => `${provider.provider}:`,
      onSome: (reason) =>
        `${provider.provider} (no child starts here now: ${FAILURE_WORDS[reason]}):`,
    });

    const lines = provider.models.map((listed) => {
      const label = Option.match(listed.label, {
        onNone: () => "",
        onSome: (name) => ` (${name})`,
      });

      return `- ${modelText(listed.model)}${label}${listed.own ? ", yours" : ""}; ${levelsText(listed.levels)}; ${listed.price}`;
    });

    const more =
      provider.omitted === 0
        ? []
        : [`  ${String(provider.omitted)} more; pass search to find them.`];

    return [head, ...lines, ...more].join("\n");
  });

  const none =
    listing.providers.length === 0
      ? [
          listing.search.length === 0
            ? "No model has a usable credential now."
            : `No model matches "${listing.search.join(" ")}".`,
        ]
      : [];

  return [
    own,
    "",
    ...sections.flatMap((section) => [section, ""]),
    ...none,
    "Where a tool takes a model, name one as provider/modelId, with :level for a thinking level (opencode-go/gpt-6-luna:high), or leave it out to run on your own model. Change the model only when the user asks for one.",
  ].join("\n");
};

export class ModelSpecError extends Schema.TaggedError<ModelSpecError>()(
  "ModelSpecError",
  {
    message: Schema.String,
    spec: Schema.String,
    reason: Schema.Literals([
      "invalid_spec",
      "unknown_model",
      "missing_credential",
      "limited",
      "failing",
    ]),
  }
) {}

const specErrorOf = (text: string, failure: Unresolved): ModelSpecError =>
  new ModelSpecError({
    message: `ModelSpecs.resolve refused "${text}": ${FAILURE_WORDS[failure.reason]}. Call models to see what a child can run on now, or leave the model out to run on your own.`,
    spec: text,
    reason: failure.reason,
  });

export class ModelSpecsUnavailable extends Schema.TaggedError<ModelSpecsUnavailable>()(
  "ModelSpecsUnavailable",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "ModelSpecs.resolve",
      "ModelSpecs.check",
      "ModelSpecs.list",
    ]),
    cause: Schema.Defect(),
  }
) {}

const unavailable =
  (operation: ModelSpecsUnavailable["operation"]) =>
  (cause: { readonly message: string }) =>
    new ModelSpecsUnavailable({
      message: `${operation} could not read the catalog or the providers: ${cause.message}. Nothing was resolved; retry.`,
      operation,
      cause,
    });

export interface PlanWindowReading {
  readonly id: string;
  readonly usedPercent: number;
  readonly exhausted: boolean;
  readonly resetsAt: Option.Option<number>;
  readonly observedAt: number;
}

export const windowSpentFor = (
  windows: ReadonlyArray<PlanWindowReading>,
  modelId: string,
  now: number
): boolean =>
  windows.some((window) => {
    const spent = window.exhausted || window.usedPercent >= 100;

    if (!spent || window.id === "monthly_spend") {
      return false;
    }

    const until = Option.getOrElse(
      window.resetsAt,
      () => window.observedAt + UNSTATED_LIMIT_MS
    );

    if (now >= until) {
      return false;
    }

    const scoped = /^seven_day_(?<model>.+)$/u.exec(window.id);

    return (
      scoped === null ||
      modelId
        .toLowerCase()
        .replaceAll("-", "_")
        .includes(scoped.groups?.model ?? "")
    );
  });

export class ModelSpecs extends Context.Service<
  ModelSpecs,
  {
    resolve(
      spec: string
    ): Effect.Effect<ResolvedModel, ModelSpecError | ModelSpecsUnavailable>;
    check(
      specs: ReadonlyArray<string>
    ): Effect.Effect<ReadonlyArray<ModelCheck>, ModelSpecsUnavailable>;
    list(
      caller: ModelsCaller,
      search: Option.Option<string>
    ): Effect.Effect<ModelListing, ModelSpecsUnavailable>;
  }
>()("cairn/server/models/ModelSpecs") {
  static readonly layerNoDeps = Layer.effect(
    ModelSpecs,
    Effect.gen(function* () {
      const settings = yield* SettingsStore;
      const catalog = yield* PiModelSource;
      const source = yield* ModelSource;
      const health = yield* ModelHealth;
      const claudeUsage = (yield* BridgeProvider).usage;

      const world = Effect.gen(function* () {
        const current = yield* settings.get;

        const listed = yield* catalog.catalog({
          bridgeEnabled: current.bridgeEnabled,
        });

        const states = new Map(
          (yield* health.all).map((report) => [report.provider, report.state])
        );

        const now = yield* Clock.currentTimeMillis;

        const windows = yield* Option.match(claudeUsage, {
          onNone: () => Effect.succeed([]),
          onSome: (usage) =>
            Effect.map(usage.current, (reading) => reading.windows),
        });

        const models = source.models();

        const lookup = (model: ModelRef) =>
          Option.fromUndefinedOr(
            models.getModel(model.provider, model.modelId)
          );

        const offered = listed.models
          .filter((model) => model.available)
          .flatMap((model) => Option.toArray(lookup(model)));

        const available = new Set(
          offered.map((model) => `${model.provider}/${model.id}`)
        );

        const found: ModelWorld = {
          catalog: lookup,
          offered,
          available: (model) => available.has(modelText(model)),
          health: (provider) => states.get(provider) ?? "unknown",
          planLimited: (model) =>
            model.provider === BRIDGE_PROVIDER &&
            windowSpentFor(windows, model.modelId, now),
        };

        return found;
      });

      const resolve = Effect.fn("ModelSpecs.resolve")(function* (spec: string) {
        const now = yield* world.pipe(
          Effect.mapError(unavailable("ModelSpecs.resolve"))
        );

        const result = resolveIn(now, spec);

        if (Result.isFailure(result)) {
          return yield* specErrorOf(spec, result.failure);
        }

        return result.success;
      });

      const check = Effect.fn("ModelSpecs.check")(
        function* (specs: ReadonlyArray<string>) {
          const now = yield* world;

          return checkIn(now, specs);
        },
        Effect.mapError(unavailable("ModelSpecs.check"))
      );

      const list = Effect.fn("ModelSpecs.list")(
        function* (caller: ModelsCaller, search: Option.Option<string>) {
          const now = yield* world;

          return listIn(now, caller, search);
        },
        Effect.mapError(unavailable("ModelSpecs.list"))
      );

      return ModelSpecs.of({ resolve, check, list });
    })
  );
}
