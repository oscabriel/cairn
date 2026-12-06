import { Effect, Schema } from "effect";

export class ShellStoreError extends Schema.TaggedError<ShellStoreError>()(
  "ShellStoreError",
  {
    message: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export const shellStoreFailure =
  (operation: string) =>
  <A, E extends Error, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new ShellStoreError({
            message: `The shell store failed in ${operation}. Nothing was committed; retry, and report it if it repeats.`,
            operation,
            cause,
          })
      )
    );
