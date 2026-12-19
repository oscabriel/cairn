import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect";

export const pathOfLocation = (): string =>
  `${globalThis.location.pathname}${globalThis.location.search}`;

export class Navigation extends Context.Service<
  Navigation,
  {
    readonly current: Effect.Effect<string>;
    push(path: string): Effect.Effect<void>;
    replace(path: string): Effect.Effect<void>;
    open(path: string): Effect.Effect<void>;
    load(path: string): Effect.Effect<void>;
    readonly changes: Stream.Stream<string>;
    readonly opened: Stream.Stream<string>;
  }
>()("cairn/web/domain/Navigation") {
  static readonly layerBrowser = Layer.effect(
    Navigation,
    Effect.gen(function* () {
      const pushed = yield* PubSub.unbounded<string>();
      const opened = yield* PubSub.unbounded<string>({ replay: 1 });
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

      const replace = Effect.fn("Navigation.replace")(function* (path: string) {
        if (path === pathOfLocation()) {
          return;
        }

        globalThis.history.replaceState(null, "", path);
        yield* PubSub.publish(pushed, path);
      });

      const open = Effect.fn("Navigation.open")(function* (path: string) {
        if (path !== pathOfLocation()) {
          globalThis.history.pushState(null, "", path);
        }

        yield* PubSub.publish(opened, path);
      });

      return Navigation.of({
        current: Effect.sync(pathOfLocation),
        push,
        replace,
        open,
        load: (path) =>
          Effect.sync(() => {
            globalThis.location.replace(path);
          }),
        changes: Stream.merge(Stream.fromPubSub(pushed), popped),
        opened: Stream.fromPubSub(opened),
      });
    })
  );

  static readonly layerMemory = (initial: string) =>
    Layer.effect(
      Navigation,
      Effect.gen(function* () {
        const path = yield* Ref.make(initial);
        const pushed = yield* PubSub.unbounded<string>();
        const opened = yield* PubSub.unbounded<string>({ replay: 1 });

        const move = Effect.fnUntraced(function* (next: string) {
          if (next !== (yield* Ref.getAndSet(path, next))) {
            yield* PubSub.publish(pushed, next);
          }
        });

        return Navigation.of({
          current: Ref.get(path),
          push: move,
          replace: move,
          open: (next) =>
            Effect.andThen(Ref.set(path, next), PubSub.publish(opened, next)),
          load: (next) => Ref.set(path, next),
          changes: Stream.fromPubSub(pushed),
          opened: Stream.fromPubSub(opened),
        });
      })
    );
}
