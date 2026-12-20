import { Context, Deferred, Effect, Layer } from "effect";

import { WatchEnded, watchRetrySchedule } from "../ops/Supervise.ts";
import { HandRegistry } from "./HandRegistry.ts";
import { Hands } from "./Hands.ts";

export class HandAccess extends Context.Service<
  HandAccess,
  {
    readonly hands: Effect.Effect<Hands["Service"]>;
    fill(hands: Hands["Service"]): Effect.Effect<void>;
  }
>()("cairn/server/hand/HandAccess") {
  static readonly layer = Layer.effect(
    HandAccess,
    Effect.map(Deferred.make<Hands["Service"]>(), (ready) =>
      HandAccess.of({
        hands: Deferred.await(ready),
        fill: (hands) => Effect.asVoid(Deferred.succeed(ready, hands)),
      })
    )
  );

  static readonly fillFromHands = Layer.effectDiscard(
    Effect.gen(function* () {
      const access = yield* HandAccess;
      const hands = yield* Hands;
      const registry = yield* HandRegistry;
      const seeded = registry.seed.pipe(
        Effect.catchDefect((defect) =>
          Effect.andThen(
            Effect.logWarning("could not take up brain.json's hands", defect),
            Effect.fail(new WatchEnded({ what: "the hand seed" }))
          )
        ),
        Effect.retry(watchRetrySchedule),
        Effect.orDie
      );

      yield* seeded.pipe(
        Effect.andThen(access.fill(hands)),
        Effect.andThen(hands.resume),
        Effect.forkScoped
      );
    })
  );
}
