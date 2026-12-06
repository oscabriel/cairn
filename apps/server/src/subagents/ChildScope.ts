import { Effect, Exit, Layer, Scope } from "effect";
import type { Context } from "effect";

export interface ChildServices<ROut> {
  readonly context: Context.Context<ROut>;
  readonly close: Effect.Effect<void>;
}

const build = Effect.fnUntraced(function* <ROut, E, RIn>(
  layer: Layer.Layer<ROut, E, RIn>
) {
  const scope = yield* Scope.fork(yield* Effect.scope);

  const context = yield* Layer.buildWithMemoMap(
    layer,
    yield* Layer.makeMemoMap,
    scope
  ).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));

  const services: ChildServices<ROut> = {
    context,
    close: Scope.close(scope, Exit.void),
  };

  return services;
});

export const ChildScope = { build } as const;
