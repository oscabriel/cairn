import { Context, Deferred, Effect, Layer } from "effect";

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

      yield* access.fill(hands);
      yield* Effect.forkScoped(hands.resume);
    })
  );
}
