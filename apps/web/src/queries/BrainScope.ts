import type { BrainId } from "@cairn/domain/Ids";
import { Effect, Layer } from "effect";
import { Query } from "effect/ui";

import type { BrainServices } from "./CairnUi.ts";
import { ConnectionSupervisor } from "./ConnectionSupervisor.ts";

export const brainLayer = (brainId: BrainId) =>
  Layer.merge(
    Layer.effectContext(
      Effect.gen(function* () {
        const supervisor = yield* ConnectionSupervisor;

        return yield* supervisor.run(brainId, Effect.context<BrainServices>());
      })
    ),
    Query.layer()
  );

export const brainScope = {
  key: (props: { readonly brainId: BrainId }) => props.brainId,
  layer: brainLayer,
};
