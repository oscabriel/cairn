import type { Context as ChordContext } from "@earendil-works/chord/context";
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import type { WatchCall } from "@earendil-works/pi-durable";
import { Effect, Option, Predicate, Schema } from "effect";
import type { Context, Exit, Fiber } from "effect";

export class DurableCallError extends Schema.TaggedError<DurableCallError>()(
  "DurableCallError",
  {
    message: Schema.String,
    operation: Schema.String,
    closed: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

export const errorText = (cause: unknown): string =>
  Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
    ? cause.message
    : String(cause);

export const isClosedError = (cause: unknown): boolean => {
  const text = errorText(cause);

  return (
    text.includes("Harness is closed") ||
    text.includes("Session is closed") ||
    text.includes("closed Session")
  );
};

export const contextFor = (signal: AbortSignal): ChordContext =>
  withAbortSignal(signal, BACKGROUND_CONTEXT);

export const durable = <A>(
  operation: string,
  run: (context: ChordContext) => Promise<A>
): Effect.Effect<A, DurableCallError> =>
  Effect.tryPromise({
    try: async (signal) => await run(contextFor(signal)),
    catch: (cause) =>
      new DurableCallError({
        message: `pi-durable ${operation} failed: ${errorText(cause)}`,
        operation,
        closed: isClosedError(cause),
        cause,
      }),
  }).pipe(Effect.withSpan(`durable.${operation}`));

export type LineFields = Readonly<
  Record<string, string | number | boolean | null>
>;

export interface DurableRunner {
  readonly promise: <A, E>(
    effect: Effect.Effect<A, E>,
    options?: Effect.RunOptions
  ) => Promise<A>;
  readonly promiseExit: <A, E>(
    effect: Effect.Effect<A, E>,
    options?: Effect.RunOptions
  ) => Promise<Exit.Exit<A, E>>;
  readonly fork: <A, E>(
    effect: Effect.Effect<A, E>,
    options?: Effect.RunOptions
  ) => Fiber.Fiber<A, E>;
  readonly syncExit: <A, E>(effect: Effect.Effect<A, E>) => Exit.Exit<A, E>;
  readonly line: (message: string, fields: LineFields) => void;
}

export const runnerOf = (context: Context.Context<never>): DurableRunner => {
  const fork = Effect.runForkWith(context);

  return {
    promise: Effect.runPromiseWith(context),
    promiseExit: Effect.runPromiseExitWith(context),
    fork,
    syncExit: Effect.runSyncExitWith(context),
    line: (message, fields) => {
      fork(Effect.logInfo(message).pipe(Effect.annotateLogs(fields)));
    },
  };
};

export const durableRunner: Effect.Effect<DurableRunner> = Effect.map(
  Effect.context(),
  runnerOf
);

export const documentCall = <A>(
  call: WatchCall<A>
): Option.Option<A | null> => {
  if (call.kind !== "value") {
    return Option.none();
  }

  return Option.some(call.retired && call.ops.length === 0 ? null : call.value);
};

export const handOff =
  <A>(onValue: (value: A) => void) =>
  async (value: A): Promise<void> => {
    onValue(value);
    await Promise.resolve();
  };
