import { Duration, Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { ThreadPageMessage } from "./Message.ts";

const RESUBSCRIBE_DELAYS_MS: ReadonlyArray<number> = [250, 1000, 5000];

export const resubscribeDelayMs = (attempt: number): number =>
  RESUBSCRIBE_DELAYS_MS[Math.min(attempt, RESUBSCRIBE_DELAYS_MS.length - 1)] ??
  0;

export const WaitToResubscribe = Command.make(
  "cairn/web/page/thread/WaitToResubscribe",
  { args: { epoch: Schema.Int, watch: Schema.Int, attempt: Schema.Int } },
  ({ attempt, epoch, watch }) =>
    Effect.sleep(Duration.millis(resubscribeDelayMs(attempt))).pipe(
      Effect.as(ThreadPageMessage.ElapsedResubscribeWait({ epoch, watch }))
    )
);

export type ThreadPageCommand = ReturnType<typeof WaitToResubscribe.make>;
