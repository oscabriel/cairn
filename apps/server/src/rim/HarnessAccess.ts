import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { Context, Deferred, Effect, Layer } from "effect";

export class HarnessAccess extends Context.Service<
  HarnessAccess,
  {
    readonly harness: Effect.Effect<PiHarness["Service"]>;
    fill(harness: PiHarness["Service"]): Effect.Effect<void>;
  }
>()("cairn/server/rim/HarnessAccess") {
  static readonly layer = Layer.effect(
    HarnessAccess,
    Effect.map(Deferred.make<PiHarness["Service"]>(), (ready) =>
      HarnessAccess.of({
        harness: Deferred.await(ready),
        fill: (harness) => Effect.asVoid(Deferred.succeed(ready, harness)),
      })
    )
  );

  static readonly fillFromHarness = Layer.effectDiscard(
    Effect.gen(function* () {
      const access = yield* HarnessAccess;

      yield* access.fill(yield* PiHarness);
    })
  );
}
