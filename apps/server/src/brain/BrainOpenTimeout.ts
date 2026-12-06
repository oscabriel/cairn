import { Context, Duration } from "effect";

export const BrainOpenTimeout = Context.Reference<Duration.Duration>(
  "cairn/server/brain/BrainOpenTimeout",
  { defaultValue: () => Duration.seconds(30) }
);
