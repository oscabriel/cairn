import type { ModelSpec, ProviderHealth } from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import { Option } from "effect";

import { parseModelSpec } from "./ModelSpecDisplay.ts";

export interface CatalogProvider {
  readonly id: string;
  readonly label: string;
  readonly health: ProviderHealth;
  readonly models: ReadonlyArray<ModelSpec>;
}

const HEALTH_RANK: Readonly<Record<ProviderHealth, number>> = {
  ok: 0,
  limited: 1,
  unknown: 2,
  failing: 3,
};

const healthier = (
  left: ProviderHealth,
  right: ProviderHealth
): ProviderHealth => (HEALTH_RANK[right] < HEALTH_RANK[left] ? right : left);

const unique = (models: ReadonlyArray<ModelSpec>): ReadonlyArray<ModelSpec> => [
  ...new Set(models),
];

export const modelCatalogOf = (
  settings: BrainSettings,
  excludeBridge: boolean
): ReadonlyArray<CatalogProvider> => {
  const byProvider = new Map<string, CatalogProvider>();

  for (const line of settings.providers) {
    if (line.account._tag !== "Connected") {
      continue;
    }

    const { account } = line;

    if (excludeBridge && account.provider === "claude-bridge") {
      continue;
    }

    const models = [...account.availableModels, ...account.enabledModels];
    const known = byProvider.get(account.provider);

    byProvider.set(
      account.provider,
      known === undefined
        ? {
            id: account.provider,
            label: account.label,
            health: account.health,
            models: unique(models),
          }
        : {
            ...known,
            health: healthier(known.health, account.health),
            models: unique([...known.models, ...models]),
          }
    );
  }

  return [...byProvider.values()].filter(
    (provider) => provider.models.length > 0
  );
};

const isOffered = (
  catalog: ReadonlyArray<CatalogProvider>,
  spec: string
): boolean => {
  const { baseSpec, providerId } = parseModelSpec(spec);

  return catalog.some(
    (provider) =>
      provider.id === providerId &&
      provider.health !== "failing" &&
      provider.models.some((model) => model === baseSpec)
  );
};

export const isModelOffered = (
  settings: BrainSettings,
  spec: string
): boolean => isOffered(modelCatalogOf(settings, false), spec);

const firstHealthyModel = (
  catalog: ReadonlyArray<CatalogProvider>
): Option.Option<ModelSpec> => {
  const ranked = catalog
    .filter((provider) => provider.health !== "failing")
    .toSorted(
      (left, right) => HEALTH_RANK[left.health] - HEALTH_RANK[right.health]
    );

  return Option.fromNullishOr(ranked[0]?.models[0]);
};

export const resolveFallbackModel = (
  settings: BrainSettings
): Option.Option<ModelSpec> => {
  const catalog = modelCatalogOf(settings, false);
  const { lastUsedModel, favoriteModels } = settings.settings;

  if (Option.exists(lastUsedModel, (spec) => isOffered(catalog, spec))) {
    return lastUsedModel;
  }

  const favorite = favoriteModels.find((spec) => isOffered(catalog, spec));

  return favorite === undefined
    ? firstHealthyModel(catalog)
    : Option.some(favorite);
};

export const hasAnyModel = (settings: BrainSettings): boolean =>
  modelCatalogOf(settings, false).length > 0;

export const NO_PROVIDER_TEXT =
  "No provider is connected. Connect one in Settings to choose a model.";

export const PICK_MODEL_TEXT =
  "Choose a model from the model menu before sending.";

export const modelNeededText = (settings: BrainSettings): string =>
  hasAnyModel(settings) ? PICK_MODEL_TEXT : NO_PROVIDER_TEXT;
