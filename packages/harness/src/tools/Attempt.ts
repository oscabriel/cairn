import type { Context as ChordContext } from "@earendil-works/chord/context";
import { Cause, Exit, Result } from "effect";
import type { Effect } from "effect";

import type { DurableRunner } from "../pi/Durable.ts";

export const STOPPED_TEXT = "The tool call was stopped before it finished.";

export const attempt = async <A>(
  runner: DurableRunner,
  effect: Effect.Effect<Result.Result<A, string>>,
  context: ChordContext
): Promise<Result.Result<A, string>> =>
  Exit.match(await runner.exit(effect, context), {
    onSuccess: (result) => result,
    onFailure: (cause) =>
      Result.fail(
        Cause.hasInterruptsOnly(cause) ? STOPPED_TEXT : Cause.pretty(cause)
      ),
  });
