import { Cause, Duration, Effect, Schedule, Schema } from "effect";

export const WATCH_RETRY_BASE = Duration.millis(200);

export const WATCH_RETRY_CAP = Duration.seconds(30);

export const watchRetrySchedule = Schedule.min([
  Schedule.exponential(WATCH_RETRY_BASE),
  Schedule.spaced(WATCH_RETRY_CAP),
]);

export class WatchEnded extends Schema.TaggedError<WatchEnded>()("WatchEnded", {
  what: Schema.String,
}) {}

export const superviseForever = <E, R>(
  what: string,
  loop: Effect.Effect<unknown, E, R>
): Effect.Effect<void, never, R> =>
  loop.pipe(
    Effect.andThen(Effect.fail(new WatchEnded({ what }))),
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning(`${what} stopped; restarting it`, cause)
    ),
    Effect.catchDefect(() => Effect.fail(new WatchEnded({ what }))),
    Effect.retry(watchRetrySchedule),
    Effect.ignore
  );
