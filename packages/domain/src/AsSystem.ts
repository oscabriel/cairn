import { Effect } from "effect";

import { CurrentActor } from "./Auth.ts";

export const asSystem =
  (name: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentActor, { _tag: "System", name });
