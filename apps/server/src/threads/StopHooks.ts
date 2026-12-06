import type { ThreadId } from "@cairn/protocol/Ids";
import type { DateTime } from "effect";
import { Context, Effect, Layer } from "effect";

export interface StopHook<E, R> {
  readonly name: string;
  run(threadId: ThreadId, stoppedAt: DateTime.Utc): Effect.Effect<void, E, R>;
}

export class StopHooks extends Context.Service<
  StopHooks,
  {
    run(threadId: ThreadId, stoppedAt: DateTime.Utc): Effect.Effect<void>;
  }
>()("cairn/server/threads/StopHooks") {
  static readonly layerNone = Layer.succeed(
    StopHooks,
    StopHooks.of({ run: () => Effect.void })
  );

  static readonly layerFrom = <E, R>(hooks: ReadonlyArray<StopHook<E, R>>) =>
    Layer.effect(
      StopHooks,
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();

        const run = Effect.fn("StopHooks.run")(function* (
          threadId: ThreadId,
          stoppedAt: DateTime.Utc
        ) {
          for (const hook of hooks) {
            yield* hook.run(threadId, stoppedAt).pipe(
              Effect.provideContext(context),
              Effect.catchCause((cause) =>
                Effect.logWarning("stop hook failed").pipe(
                  Effect.annotateLogs({
                    event: "stop_hook_failed",
                    hook: hook.name,
                    threadId,
                    cause: String(cause),
                  })
                )
              )
            );
          }
        });

        return StopHooks.of({ run });
      })
    );
}
