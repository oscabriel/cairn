import { stopEventReactors } from "./brain/EventReactors.ts";
import type { EventReactors } from "./brain/EventReactors.ts";
import type { Registered } from "./brain/Feature.ts";
import { FEATURES } from "./Features.ts";
import type { Feature } from "./Features.ts";
import type { ShutdownHook } from "./Shutdown.ts";

type HookServices =
  | EventReactors
  | (Registered<Feature, "closeHooks"> extends ShutdownHook<infer R>
      ? R
      : never);

export const closeHooksOf = (
  features: ReadonlyArray<Feature>
): ReadonlyArray<ShutdownHook<HookServices>> => [
  ...features.flatMap(
    (feature): ReadonlyArray<Registered<Feature, "closeHooks">> =>
      feature.closeHooks
  ),
  stopEventReactors,
];

export const shutdownHooks = closeHooksOf(FEATURES);
