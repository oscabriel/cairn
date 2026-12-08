import { Cairn, CairnHandlers } from "@cairn/domain/Cairn";
import { Context, Deferred, Effect, Layer } from "effect";

export const DomainModel = Cairn.layer(CairnHandlers);

export type DomainServices = Layer.Success<typeof DomainModel>;

export class DomainAccess extends Context.Service<
  DomainAccess,
  {
    run<A, E>(effect: Effect.Effect<A, E, DomainServices>): Effect.Effect<A, E>;
    fill(context: Context.Context<DomainServices>): Effect.Effect<void>;
  }
>()("cairn/server/model/DomainAccess") {
  static readonly layer = Layer.effect(
    DomainAccess,
    Effect.map(Deferred.make<Context.Context<DomainServices>>(), (ready) =>
      DomainAccess.of({
        run: (effect) =>
          Effect.flatMap(Deferred.await(ready), (context) =>
            Effect.provideContext(effect, context)
          ),
        fill: (context) => Effect.asVoid(Deferred.succeed(ready, context)),
      })
    )
  );

  static readonly fillFromModel = Layer.effectDiscard(
    Effect.gen(function* () {
      const access = yield* DomainAccess;
      const context = yield* Effect.context<DomainServices>();

      yield* access.fill(context);
    })
  );
}
