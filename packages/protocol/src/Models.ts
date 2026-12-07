import { Schema } from "effect";

import { DisplayText, NonNegativeInt, TrimmedNonEmptyString } from "./Ids.ts";

export const ThinkingLevel = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export type ThinkingLevel = typeof ThinkingLevel.Type;

export const ModelRef = Schema.Struct({
  provider: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
});

export type ModelRef = typeof ModelRef.Type;

export const ModelListing = Schema.Struct({
  provider: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
  name: DisplayText,
  thinkingLevels: Schema.Array(ThinkingLevel),
  acceptsImages: Schema.Boolean,
  contextWindow: Schema.OptionFromNullOr(NonNegativeInt),
  available: Schema.Boolean,
});

export type ModelListing = typeof ModelListing.Type;

export const ModelDefaults = Schema.Struct({
  model: ModelRef,
  thinkingLevel: ThinkingLevel,
});

export type ModelDefaults = typeof ModelDefaults.Type;

export const ModelCatalog = Schema.Struct({
  models: Schema.Array(ModelListing),
  defaults: ModelDefaults,
});

export type ModelCatalog = typeof ModelCatalog.Type;

export const ProviderStatus = Schema.Struct({
  provider: TrimmedNonEmptyString,
  name: DisplayText,
  credential: Schema.Literals(["api-key", "subscription", "none"]),
  state: Schema.Literals(["ready", "missing", "refused", "unknown"]),
  detail: Schema.OptionFromNullOr(DisplayText),
});

export type ProviderStatus = typeof ProviderStatus.Type;
