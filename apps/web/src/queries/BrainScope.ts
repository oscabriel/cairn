import type { BrainId } from "@cairn/domain/Ids";
import { Effect, Layer, Option, Stream } from "effect";
import { Query } from "effect/ui";

import type { BrainServices } from "./CairnUi.ts";
import { ConnectionSupervisor, isLive } from "./ConnectionSupervisor.ts";
import type { Connections } from "./ConnectionSupervisor.ts";

const answers = (current: Connections, brainId: BrainId): boolean =>
  Option.exists(Option.fromUndefinedOr(current.get(brainId)), isLive);

const brainAnswers = (brainId: BrainId) =>
  Layer.effect(
    Query.Connectivity,
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;
      const signal = Query.makeSignal(
        Option.exists(yield* supervisor.get(brainId), isLive)
      );

      yield* supervisor.changes.pipe(
        Stream.map((current) => answers(current, brainId)),
        Stream.changes,
        Stream.runForEach((live) =>
          Effect.sync(() => {
            signal.set(live);
          })
        ),
        Effect.forkScoped
      );

      return signal;
    })
  );

export const brainLayer = (brainId: BrainId) =>
  Layer.merge(
    Layer.effectContext(
      Effect.gen(function* () {
        const supervisor = yield* ConnectionSupervisor;

        return yield* supervisor.run(brainId, Effect.context<BrainServices>());
      })
    ),
    Query.layer().pipe(Layer.provide(brainAnswers(brainId)))
  );

export const brainScope = {
  key: (props: { readonly brainId: BrainId }) => props.brainId,
  layer: brainLayer,
};
