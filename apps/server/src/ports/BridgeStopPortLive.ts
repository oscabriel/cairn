import type { ThreadId } from "@cairn/domain/Ids";
import { BridgeStopPort } from "@cairn/domain/Ports";
import { Context, Effect, Layer } from "effect";

export class BridgeStopHook extends Context.Reference<
  (threadId: ThreadId) => Effect.Effect<void>
>("cairn/server/ports/BridgeStopHook", {
  defaultValue: () => () => Effect.void,
}) {}

export class BridgeClosing extends Context.Reference<Effect.Effect<void>>(
  "cairn/server/ports/BridgeClosing",
  { defaultValue: () => Effect.void }
) {}

export const BridgeStopPortLive = Layer.effect(
  BridgeStopPort,
  Effect.gen(function* () {
    const hook = yield* BridgeStopHook;

    return BridgeStopPort.of({
      fire: (threadId) =>
        hook(threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("the bridge stop hook failed", cause)
          )
        ),
    });
  })
);

export const BridgeShutdown = Layer.effectDiscard(
  Effect.gen(function* () {
    const beginClosing = yield* BridgeClosing;

    yield* Effect.addFinalizer(() =>
      beginClosing.pipe(
        Effect.andThen(Effect.logInfo("the bridge began closing")),
        Effect.catchCause((cause) =>
          Effect.logWarning("the bridge could not begin closing", cause)
        )
      )
    );
  })
);
