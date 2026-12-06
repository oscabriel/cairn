// The shutdown hooks' order and timeouts, in process: they run in order when the scope closes,
// past a failing hook and a hanging one, and `begin` reports closing once.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";

import { Shutdown, shutdownHook } from "./Shutdown.ts";

describe("Shutdown hooks", () => {
  it.effect(
    "run in order when the scope closes, past a failing and a hanging hook",
    () =>
      Effect.gen(function* () {
        const order = yield* Ref.make<ReadonlyArray<string>>([]);

        const record = (name: string) =>
          Ref.update(order, (seen) => [...seen, name]);

        const scope = yield* Scope.make();

        yield* Layer.buildWithScope(
          Shutdown.layerFrom([
            shutdownHook("first", record("first")),
            shutdownHook(
              "failing",
              Effect.andThen(record("failing"), Effect.fail("broken"))
            ),
            shutdownHook(
              "hanging",
              Effect.andThen(record("hanging"), Effect.never),
              "1 second"
            ),
            shutdownHook("last", record("last")),
          ]),
          scope
        );

        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkChild
        );

        yield* TestClock.adjust("1 second");
        yield* Fiber.join(closing);

        assert.deepStrictEqual(yield* Ref.get(order), [
          "first",
          "failing",
          "hanging",
          "last",
        ]);
      })
  );

  it.effect("reports closing once begin is called, once", () =>
    Effect.gen(function* () {
      const shutdown = yield* Shutdown;

      assert.isFalse(yield* shutdown.isClosing);
      yield* shutdown.begin;
      yield* shutdown.begin;
      assert.isTrue(yield* shutdown.isClosing);
    }).pipe(Effect.provide(Shutdown.layerFrom<never>([])))
  );
});
