import type { Context as ChordContext } from "@earendil-works/chord/context";
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import { Cause, Effect, Exit, Predicate, Schema } from "effect";

export class PiDurableError extends Schema.TaggedError<PiDurableError>()(
  "PiDurableError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export const errorText = (cause: unknown): string =>
  Predicate.isError(cause) ? cause.message : String(cause);

export const durable = <A>(
  operation: string,
  run: (context: ChordContext) => Promise<A>
): Effect.Effect<A, PiDurableError> =>
  Effect.tryPromise({
    try: async (signal) =>
      await run(withAbortSignal(signal, BACKGROUND_CONTEXT)),
    catch: (cause) =>
      new PiDurableError({
        operation,
        message: `pi-durable ${operation} failed: ${errorText(cause)}`,
        cause,
      }),
  }).pipe(Effect.withSpan(`durable.${operation}`));

export class EffectCallbackFailed extends Schema.TaggedError<EffectCallbackFailed>()(
  "EffectCallbackFailed",
  {
    message: Schema.String,
  }
) {}

export interface DurableRunner {
  run<A, E>(effect: Effect.Effect<A, E>, context: ChordContext): Promise<A>;
  exit<A, E>(
    effect: Effect.Effect<A, E>,
    context: ChordContext
  ): Promise<Exit.Exit<A, E>>;
  sync<A>(effect: Effect.Effect<A>): A;
}

const failureText = <E>(cause: Cause.Cause<E>): string =>
  Cause.hasInterruptsOnly(cause) ? "interrupted" : Cause.pretty(cause);

export const durableRunner: Effect.Effect<DurableRunner> = Effect.map(
  Effect.context(),
  (services): DurableRunner => {
    const exitOf = Effect.runPromiseExitWith(services);
    const syncOf = Effect.runSyncWith(services);

    return {
      exit: async (effect, context) =>
        await exitOf(effect, { signal: context.abortSignal }),
      run: async (effect, context) => {
        const exit = await exitOf(effect, { signal: context.abortSignal });

        if (Exit.isSuccess(exit)) {
          return exit.value;
        }

        throw new EffectCallbackFailed({ message: failureText(exit.cause) });
      },
      sync: (effect) => syncOf(effect),
    };
  }
);
