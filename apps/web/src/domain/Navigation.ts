import {
  Context,
  Effect,
  Layer,
  PubSub,
  Stream,
  SubscriptionRef,
} from "effect";

const pathOfLocation = (): string =>
  `${globalThis.location.pathname}${globalThis.location.search}`;

export class Navigation extends Context.Service<
  Navigation,
  {
    readonly current: Effect.Effect<string>;
    push(path: string): Effect.Effect<void>;
    readonly changes: Stream.Stream<string>;
  }
>()("cairn/web/domain/Navigation") {
  static readonly layerBrowser = Layer.effect(
    Navigation,
    Effect.gen(function* () {
      const pushed = yield* PubSub.unbounded<string>();
      const popped = Stream.fromEventListener(globalThis, "popstate").pipe(
        Stream.map(pathOfLocation)
      );

      const push = Effect.fn("Navigation.push")(function* (path: string) {
        if (path === pathOfLocation()) {
          return;
        }

        globalThis.history.pushState(null, "", path);
        yield* PubSub.publish(pushed, path);
      });

      return Navigation.of({
        current: Effect.sync(pathOfLocation),
        push,
        changes: Stream.merge(Stream.fromPubSub(pushed), popped),
      });
    })
  );

  static readonly layerMemory = (initial: string) =>
    Layer.effect(
      Navigation,
      Effect.gen(function* () {
        const path = yield* SubscriptionRef.make(initial);

        return Navigation.of({
          current: SubscriptionRef.get(path),
          push: (next) => SubscriptionRef.set(path, next),
          changes: SubscriptionRef.changes(path).pipe(Stream.drop(1)),
        });
      })
    );
}
