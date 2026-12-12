import type { BrainId } from "@cairn/domain/Ids";
import { Clock, Context, Effect, Layer, Ref, Schedule, Stream } from "effect";
import type { Duration } from "effect";

export interface ClockReading {
  readonly brainMs: number;
  readonly askedAtMs: number;
  readonly answeredAtMs: number;
}

export const offsetOfReading = (reading: ClockReading): number => {
  if (reading.brainMs > reading.answeredAtMs) {
    return reading.brainMs - reading.answeredAtMs;
  }

  return reading.brainMs < reading.askedAtMs
    ? reading.brainMs - reading.askedAtMs
    : 0;
};

export class BrainClock extends Context.Service<
  BrainClock,
  {
    record(brainId: BrainId, reading: ClockReading): Effect.Effect<void>;
    offsetOf(brainId: BrainId): Effect.Effect<number>;
    nowOf(brainId: BrainId): Effect.Effect<number>;
  }
>()("cairn/web/queries/BrainClock") {
  static readonly layer = Layer.effect(
    BrainClock,
    Effect.gen(function* () {
      const offsets = yield* Ref.make<ReadonlyMap<BrainId, number>>(new Map());

      const offsetOf = (brainId: BrainId) =>
        Effect.map(Ref.get(offsets), (known) => known.get(brainId) ?? 0);

      return BrainClock.of({
        record: (brainId, reading) =>
          Ref.update(
            offsets,
            (known) => new Map([...known, [brainId, offsetOfReading(reading)]])
          ),
        offsetOf,
        nowOf: (brainId) =>
          Effect.zipWith(
            Clock.currentTimeMillis,
            offsetOf(brainId),
            (deviceMs, offset) => deviceMs + offset
          ),
      });
    })
  );

  static readonly layerTest = this.layer;
}

export const brainClockTicks = (
  brainId: BrainId,
  interval: Duration.Duration
): Stream.Stream<number, never, BrainClock> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const clock = yield* BrainClock;

      return Stream.fromEffectSchedule(
        clock.nowOf(brainId),
        Schedule.spaced(interval)
      );
    })
  );
