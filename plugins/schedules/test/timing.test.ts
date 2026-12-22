import assert from "node:assert/strict";
import { it } from "node:test";

import type { Timing } from "../timing.ts";
import { firstAfter, isMissed, nextAfter } from "../timing.ts";

const at = (text: string): number => Date.parse(text);

const text = (value: number | undefined): string =>
  value === undefined ? "never" : new Date(value).toISOString();

const ALL = [0, 1, 2, 3, 4, 5, 6];

const daily = (time: string, days = ALL, timeZone = "America/New_York") =>
  ({ kind: "daily", time, days, timeZone }) satisfies Timing;

it("finds the next local time on a chosen day", () => {
  assert.equal(
    text(firstAfter(daily("09:30"), at("2026-12-22T14:29:00Z"))),
    "2026-12-22T14:30:00.000Z"
  );

  assert.equal(
    text(firstAfter(daily("09:30"), at("2026-12-22T14:30:00Z"))),
    "2026-12-23T14:30:00.000Z"
  );

  assert.equal(
    text(firstAfter(daily("09:30", [1]), at("2026-12-22T14:30:00Z"))),
    "2026-12-28T14:30:00.000Z"
  );
});

it("keeps the local time across a clock change", () => {
  assert.equal(
    text(firstAfter(daily("09:30"), at("2026-03-08T04:00:00Z"))),
    "2026-03-08T13:30:00.000Z"
  );

  assert.equal(
    text(firstAfter(daily("01:30"), at("2026-11-01T04:00:00Z"))),
    "2026-11-01T05:30:00.000Z"
  );

  assert.equal(
    text(firstAfter(daily("02:30"), at("2026-03-08T04:00:00Z"))),
    "2026-03-08T07:30:00.000Z"
  );

  assert.equal(
    text(
      firstAfter(
        daily("09:00", ALL, "Pacific/Kiritimati"),
        at("2026-12-22T18:00:00Z")
      )
    ),
    "2026-12-22T19:00:00.000Z"
  );
});

it("sends one run for the intervals an outage passed", () => {
  const every = { kind: "every", minutes: 10 } satisfies Timing;
  const slot = at("2026-12-22T10:00:00Z");
  const now = at("2026-12-22T10:47:00Z");

  assert.equal(isMissed(every, slot, now), false);
  assert.equal(text(nextAfter(every, slot, now)), "2026-12-22T10:50:00.000Z");
});

it("misses a time more than ten minutes ago", () => {
  const slot = at("2026-12-22T14:30:00Z");

  assert.equal(isMissed(daily("09:30"), slot, slot + 600_000), false);
  assert.equal(isMissed(daily("09:30"), slot, slot + 600_001), true);

  assert.equal(
    text(nextAfter(daily("09:30"), slot, at("2026-12-25T14:35:00Z"))),
    "2026-12-25T14:30:00.000Z"
  );

  assert.equal(nextAfter({ kind: "once", at: slot }, slot, slot), undefined);
});
