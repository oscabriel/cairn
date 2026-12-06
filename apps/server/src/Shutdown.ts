import {
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Ref,
} from "effect";

export interface ShutdownHook<R> {
  readonly name: string;
  readonly close: Effect.Effect<void, never, R>;
  readonly timeout: Duration.Duration;
}

export const shutdownHook = <E, R>(
  name: string,
  close: Effect.Effect<void, E, R>,
  timeout: Duration.Input = "5 seconds"
): ShutdownHook<R> => ({
  name,
  close: close.pipe(
    Effect.catchCause((cause) =>
      Effect.logError("shutdown hook failed").pipe(
        Effect.annotateLogs({
          event: "shutdown_hook_failed",
          hook: name,
          cause: String(cause),
        })
      )
    )
  ),
  timeout: Duration.fromInputUnsafe(timeout),
});

export const SHUTDOWN_SLOW_AFTER = "20 seconds";

export class Shutdown extends Context.Service<
  Shutdown,
  {
    readonly begin: Effect.Effect<void>;
    readonly isClosing: Effect.Effect<boolean>;
  }
>()("cairn/server/Shutdown") {
  static readonly layerFrom = <R>(hooks: ReadonlyArray<ShutdownHook<R>>) =>
    Layer.effect(
      Shutdown,
      Effect.gen(function* () {
        const startedAt = yield* Ref.make(Option.none<number>());

        const begin = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          const first = yield* Ref.modify(startedAt, (current) =>
            Option.isNone(current) ? [true, Option.some(now)] : [false, current]
          );

          if (first) {
            yield* Effect.logInfo("closing").pipe(
              Effect.annotateLogs({ event: "closing" })
            );
          }
        }).pipe(Effect.withSpan("Shutdown.begin"));

        const runHooks = Effect.gen(function* () {
          yield* begin;

          const watchdog = yield* Effect.logWarning("shutdown_slow").pipe(
            Effect.annotateLogs({ event: "shutdown_slow" }),
            Effect.delay(SHUTDOWN_SLOW_AFTER),
            Effect.forkDetach
          );

          for (const hook of hooks) {
            yield* hook.close.pipe(
              Effect.timeoutOrElse({
                duration: hook.timeout,
                orElse: () =>
                  Effect.logWarning("shutdown hook timed out").pipe(
                    Effect.annotateLogs({
                      event: "shutdown_hook_timeout",
                      hook: hook.name,
                    })
                  ),
              })
            );
          }

          yield* Fiber.interrupt(watchdog);
          const now = yield* Clock.currentTimeMillis;
          const began = Option.getOrElse(yield* Ref.get(startedAt), () => now);
          const ms = now - began;

          yield* Effect.logInfo(`closed ${ms}`).pipe(
            Effect.annotateLogs({ event: "closed", ms })
          );
        });

        yield* Effect.addFinalizer(() => runHooks);

        return Shutdown.of({
          begin,
          isClosing: Effect.map(Ref.get(startedAt), Option.isSome),
        });
      })
    );
}
