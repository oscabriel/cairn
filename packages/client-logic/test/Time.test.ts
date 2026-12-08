import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import {
  formatDuration,
  formatRelativeTimeLabel,
  formatSidebarAge,
  formatWorkingDurationLabel,
  msUntilRelativeTimeChange,
  relativeTimeElapsedMs,
} from "../src/Time.ts";

const time = (iso: string) => DateTime.makeUnsafe(iso);

const nowMs = Date.parse("2026-04-07T12:00:00.000Z");

describe("relative time boundaries", () => {
  it("waits for the label to change instead of the next second", () => {
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-04-07T11:59:40.000Z"), nowMs),
      40_000
    );
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-04-07T11:57:30.000Z"), nowMs),
      30_000
    );
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-04-07T08:30:00.000Z"), nowMs),
      30 * 60_000
    );
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-04-05T00:00:00.000Z"), nowMs),
      12 * 3_600_000
    );
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-04-07T12:00:10.000Z"), nowMs),
      70_000
    );
    assert.strictEqual(
      msUntilRelativeTimeChange(time("2026-06-01T00:00:00.000Z"), nowMs),
      86_400_000
    );
  });

  it("keeps the elapsed snapshot stable while the label is unchanged", () => {
    const at = time("2026-04-07T11:57:30.000Z");

    assert.strictEqual(relativeTimeElapsedMs(at, nowMs), 2 * 60_000);
    assert.strictEqual(relativeTimeElapsedMs(at, nowMs + 29_999), 2 * 60_000);
    assert.strictEqual(relativeTimeElapsedMs(at, nowMs + 30_000), 3 * 60_000);
  });
});

describe(formatRelativeTimeLabel, () => {
  it("reads just now, then minutes, hours and days ago", () => {
    assert.strictEqual(
      formatRelativeTimeLabel(time("2026-04-07T11:59:30.000Z"), nowMs),
      "just now"
    );
    assert.strictEqual(
      formatRelativeTimeLabel(time("2026-04-07T11:45:00.000Z"), nowMs),
      "15m ago"
    );
    assert.strictEqual(
      formatRelativeTimeLabel(time("2026-04-07T06:00:00.000Z"), nowMs),
      "6h ago"
    );
    assert.strictEqual(
      formatRelativeTimeLabel(time("2026-04-03T12:00:00.000Z"), nowMs),
      "4d ago"
    );
  });

  it("compacts to the sidebar's form", () => {
    assert.strictEqual(
      formatSidebarAge(time("2026-04-07T11:59:30.000Z"), nowMs),
      "now"
    );
    assert.strictEqual(
      formatSidebarAge(time("2026-04-07T09:00:00.000Z"), nowMs),
      "3h"
    );
  });
});

describe(formatWorkingDurationLabel, () => {
  it.each([
    [0, "0s"],
    [42_000, "42s"],
    [12 * 60_000, "12m"],
    [65 * 60_000, "1h 5m"],
    [Number.NaN, "0s"],
  ])("formats %d ms as %s", (elapsedMs, expected) => {
    assert.strictEqual(formatWorkingDurationLabel(elapsedMs), expected);
  });
});

describe(formatDuration, () => {
  it.each([
    [0, "1ms"],
    [250, "250ms"],
    [1500, "1.5s"],
    [9950, "10s"],
    [22_000, "22s"],
    [59_499, "59s"],
    [59_500, "1m"],
    [59_999, "1m"],
    [60_000, "1m"],
    [65_000, "1m 5s"],
    [119_500, "2m"],
    [3_599_499, "59m 59s"],
    [3_599_500, "1h"],
    [3_600_000, "1h"],
    [3_601_000, "1h 1s"],
    [3_660_000, "1h 1m"],
    [3_661_000, "1h 1m 1s"],
    [7_199_500, "2h"],
    [25_190_000, "6h 59m 50s"],
    [90_061_000, "25h 1m 1s"],
  ])("formats %d ms as %s", (durationMs, expected) => {
    assert.strictEqual(formatDuration(durationMs), expected);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    "handles invalid durations: %s",
    (durationMs) => {
      assert.strictEqual(formatDuration(durationMs), "0ms");
    }
  );
});
