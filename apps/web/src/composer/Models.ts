import { condensedModelName } from "@cairn/client-logic/ModelName";
import {
  modelPickerModelKey,
  rankModelSearch,
} from "@cairn/client-logic/ModelSearch";
import type { SearchableModel } from "@cairn/client-logic/ModelSearch";
import type {
  ModelListing,
  ModelRef,
  ThinkingLevel,
} from "@cairn/protocol/Models";
import { Array, Option } from "effect";

import { activeDraft, draftProject, isDraftTarget } from "./Drafts.ts";
import type { Model } from "./Model.ts";

export const findListing = (
  model: Model,
  ref: ModelRef
): Option.Option<ModelListing> =>
  Option.flatMap(model.catalog, (catalog) =>
    Array.findFirst(
      catalog.models,
      (listing) =>
        listing.provider === ref.provider && listing.modelId === ref.modelId
    )
  );

const serverDefaults = (model: Model) =>
  Option.orElse(
    Option.map(model.catalog, (catalog) => catalog.defaults),
    () => model.context.defaults
  );

export const resolvedModel = (model: Model): Option.Option<ModelRef> => {
  if (!isDraftTarget(model)) {
    return Option.map(model.context.thread, (thread) => ({
      provider: thread.provider,
      modelId: thread.modelId,
    }));
  }

  const draft = activeDraft(model);

  return Option.firstSomeOf([
    draft.model,
    Option.flatMap(draftProject(model), (project) => project.defaultModel),
    Option.map(serverDefaults(model), (defaults) => defaults.model),
  ]);
};

export const thinkingLevels = (model: Model): ReadonlyArray<ThinkingLevel> =>
  Option.match(
    Option.flatMap(resolvedModel(model), (ref) => findListing(model, ref)),
    {
      onNone: () => [],
      onSome: (listing) => listing.thinkingLevels,
    }
  );

export const clampThinking = (
  level: ThinkingLevel,
  levels: ReadonlyArray<ThinkingLevel>
): ThinkingLevel => {
  if (levels.length === 0 || levels.includes(level)) {
    return level;
  }

  return levels.includes("medium") ? "medium" : (levels.at(-1) ?? level);
};

export const resolvedThinking = (
  model: Model
): Option.Option<ThinkingLevel> => {
  if (!isDraftTarget(model)) {
    return Option.map(model.context.thread, (thread) => thread.thinkingLevel);
  }

  return Option.map(
    Option.orElse(activeDraft(model).thinking, () =>
      Option.map(serverDefaults(model), (defaults) => defaults.thinkingLevel)
    ),
    (level) => clampThinking(level, thinkingLevels(model))
  );
};

export const modelLabel = (model: Model): string =>
  Option.match(resolvedModel(model), {
    onNone: () => "Choose a model",
    onSome: (ref) =>
      Option.match(findListing(model, ref), {
        onNone: () => ref.modelId,
        onSome: (listing) => listing.name,
      }),
  });

export const thinkingLabel = (level: ThinkingLevel): string =>
  level === "xhigh"
    ? "Extra high"
    : `${level.charAt(0).toUpperCase()}${level.slice(1)}`;

export const pillLabel = (model: Model): string =>
  Option.match(resolvedModel(model), {
    onNone: () => "Choose a model",
    onSome: (ref) => {
      const name = condensedModelName(ref.modelId);

      return Option.match(
        Option.filter(
          resolvedThinking(model),
          () =>
            !Option.exists(
              findListing(model, ref),
              (listing) => listing.thinkingLevels.length === 0
            )
        ),
        {
          onNone: () => name,
          onSome: (level) => `${name} · ${thinkingLabel(level)}`,
        }
      );
    },
  });

const PROVIDER_NAMES = new Map([
  ["claude-bridge", "Claude"],
  ["anthropic", "Anthropic API"],
  ["openai", "OpenAI"],
  ["openai-codex", "OpenAI Codex"],
  ["opencode", "OpenCode"],
  ["opencode-go", "OpenCode Go"],
]);

export const providerLabel = (provider: string): string =>
  PROVIDER_NAMES.get(provider) ??
  provider
    .split(/[-_]/u)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");

const searchable =
  (favorites: ReadonlyArray<string>) =>
  (listing: ModelListing): SearchableModel => ({
    provider: listing.provider,
    providerName: providerLabel(listing.provider),
    name: listing.name,
    modelId: listing.modelId,
    isFavorite: favorites.includes(
      modelPickerModelKey(listing.provider, listing.modelId)
    ),
  });

export interface ModelGroup {
  readonly id: string;
  readonly label: string;
  readonly models: ReadonlyArray<ModelListing>;
}

export const modelGroups = (
  model: Model,
  query: string
): ReadonlyArray<ModelGroup> => {
  const listings = Option.match(model.catalog, {
    onNone: () => [],
    onSome: (catalog) => catalog.models,
  });

  const { favoriteModels } = model.settings;

  if (query.trim().length > 0) {
    return [
      {
        id: "results",
        label: "Results",
        models: rankModelSearch(listings, query, searchable(favoriteModels)),
      },
    ];
  }

  const favorites = Array.filter(listings, (listing) =>
    favoriteModels.includes(
      modelPickerModelKey(listing.provider, listing.modelId)
    )
  );

  const providers = Array.dedupe(listings.map((listing) => listing.provider));

  const groups = providers.map((provider) => ({
    id: provider,
    label: providerLabel(provider),
    models: Array.filter(listings, (listing) => listing.provider === provider),
  }));

  return favorites.length === 0
    ? groups
    : [{ id: "favorites", label: "Favorites", models: favorites }, ...groups];
};

export const FAVORITES_RAIL_ID = "favorites";

export interface PickerRailItem {
  readonly id: string;
  readonly label: string;
}

export const pickerRail = (model: Model): ReadonlyArray<PickerRailItem> =>
  modelGroups(model, "").map((group) => ({
    id: group.id,
    label: group.label,
  }));

export const pickerProvider = (
  model: Model,
  picked: Option.Option<string>
): Option.Option<string> => {
  const ids = pickerRail(model).map((item) => item.id);

  return Option.firstSomeOf([
    Option.filter(picked, (id) => ids.includes(id)),
    Option.filter(
      Option.map(resolvedModel(model), (ref) => ref.provider),
      (id) => ids.includes(id)
    ),
    Array.head(ids),
  ]);
};

export interface PickerSection {
  readonly label: string;
  readonly models: ReadonlyArray<ModelListing>;
  readonly search: boolean;
}

export const pickerSection = (
  model: Model,
  query: string,
  picked: Option.Option<string>
): PickerSection => {
  const groups = modelGroups(model, query);

  if (query.trim().length > 0) {
    return {
      label: "Results",
      models: Array.flatMap(groups, (group) => group.models),
      search: true,
    };
  }

  return Option.match(
    Option.flatMap(pickerProvider(model, picked), (id) =>
      Array.findFirst(groups, (group) => group.id === id)
    ),
    {
      onNone: () => ({ label: "Models", models: [], search: false }),
      onSome: (group) => ({
        label: group.label,
        models: group.models,
        search: false,
      }),
    }
  );
};
