import { Effect } from "effect";

export const skipBecause =
  (decision: string) =>
  (error: { readonly _tag: string }): Effect.Effect<void> =>
    Effect.logInfo(decision).pipe(
      Effect.annotateLogs({ event: decision, reason: error._tag })
    );
