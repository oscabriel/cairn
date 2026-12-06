import { Effect, Layer } from "effect";

import { CodeMode } from "./brain/CodeMode.ts";
import { CodingTools } from "./brain/CodingTools.ts";
import { Extensions } from "./brain/Extensions.ts";
import type { CairnExtension, FeatureHooks } from "./brain/Extensions.ts";
import type { Registered } from "./brain/Feature.ts";
import { FEATURES } from "./Features.ts";
import type { Feature } from "./Features.ts";
import { GitVersionLive } from "./git/GitVersionLive.ts";

export const extensionSourcesOf = (features: ReadonlyArray<Feature>) =>
  features.flatMap(
    (feature): ReadonlyArray<Registered<Feature, "extensionSources">> =>
      feature.extensionSources
  );

export const extensionLayersOf = (features: ReadonlyArray<Feature>) =>
  features.map((feature) => feature.extensionLayer);

export const featureHooksOf = (
  features: ReadonlyArray<Feature>
): FeatureHooks<Effect.Services<Registered<Feature, "answered">>> => ({
  documents: features.flatMap(
    (feature): FeatureHooks<never>["documents"] => feature.documents
  ),
  answered: features.flatMap(
    (feature): ReadonlyArray<Registered<Feature, "answered">> =>
      feature.answered
  ),
  steer: features.flatMap((feature) => feature.steer),
  holdWakes: features.flatMap((feature) => feature.holdWakes),
});

const sources = [
  CodingTools.useSync((tools) => tools.extension),
  CodeMode.useSync((codemode) => codemode.extension),
  ...extensionSourcesOf(FEATURES),
];

const hooks = featureHooksOf(FEATURES);

type SourceServices = Effect.Services<(typeof sources)[number]>;

const dependencies = Layer.mergeAll(
  CodingTools.layerNoDeps.pipe(Layer.provide(GitVersionLive)),
  CodeMode.layer,
  ...extensionLayersOf(FEATURES)
);

export const ExtensionSet = {
  layer: Extensions.fromFeatures<never, SourceServices, never>(
    sources,
    hooks
  ).pipe(Layer.provide(dependencies)),
  withExtra: (extra: ReadonlyArray<CairnExtension>) =>
    Extensions.fromFeatures<never, SourceServices, never>(
      [...sources, ...extra.map((extension) => Effect.succeed(extension))],
      hooks
    ).pipe(Layer.provide(dependencies)),
};
