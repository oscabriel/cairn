import { nextAtTime } from "./zoned-time.ts";

export type Timing =
  | { readonly kind: "every"; readonly minutes: number }
  | {
      readonly kind: "daily";
      readonly time: string;
      readonly days: ReadonlyArray<number>;
      readonly timeZone: string;
    }
  | { readonly kind: "once"; readonly at: number };

export const MISSED_AFTER_MS = 10 * 60_000;

const MINUTE_MS = 60_000;

export const firstAfter = (timing: Timing, now: number): number | undefined => {
  if (timing.kind === "every") {
    return now + timing.minutes * MINUTE_MS;
  }

  if (timing.kind === "daily") {
    return nextAtTime(timing, now);
  }

  return timing.at > now ? timing.at : undefined;
};

export const nextAfter = (
  timing: Timing,
  slot: number,
  now: number
): number | undefined => {
  if (timing.kind === "every") {
    const every = timing.minutes * MINUTE_MS;
    const passed = Math.floor(Math.max(0, now - slot) / every) + 1;

    return slot + passed * every;
  }

  return timing.kind === "daily"
    ? nextAtTime(timing, Math.max(slot, now - MISSED_AFTER_MS - 1))
    : undefined;
};

export const isMissed = (timing: Timing, slot: number, now: number): boolean =>
  timing.kind !== "every" && now - slot > MISSED_AFTER_MS;
