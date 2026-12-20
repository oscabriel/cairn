import { DateTime } from "effect";

import type { TimestampFormat } from "../../domain/ClientSettings.ts";

export const LOCAL_ZONE: DateTime.TimeZone = DateTime.zoneMakeLocal();

const MONTHS: ReadonlyArray<string> = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const SECOND_MS = 1000;

const MINUTE_MS = 60 * SECOND_MS;

const HOUR_MS = 60 * MINUTE_MS;

const DAY_MS = 24 * HOUR_MS;

const JUST_NOW_MS = 45 * SECOND_MS;

interface CalendarParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const partsAt = (ms: number, zone: DateTime.TimeZone): CalendarParts => {
  const parts = DateTime.toParts(
    DateTime.makeZonedUnsafe(ms, { timeZone: zone })
  );

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
};

const twoDigits = (value: number): string => String(value).padStart(2, "0");

const clockOf = (parts: CalendarParts): string =>
  `${twoDigits(parts.hour)}:${twoDigits(parts.minute)}`;

const monthDay = (parts: CalendarParts): string =>
  `${MONTHS[parts.month - 1] ?? ""} ${String(parts.day)}`;

const sameDay = (left: CalendarParts, right: CalendarParts): boolean =>
  left.year === right.year &&
  left.month === right.month &&
  left.day === right.day;

const dateLabel = (parts: CalendarParts, now: CalendarParts): string =>
  parts.year === now.year
    ? monthDay(parts)
    : `${monthDay(parts)}, ${String(parts.year)}`;

export const formatTimestamp = (
  atMs: number,
  nowMs: number,
  format: TimestampFormat,
  zone: DateTime.TimeZone = LOCAL_ZONE
): string => {
  const parts = partsAt(atMs, zone);
  const now = partsAt(nowMs, zone);
  const yesterday = partsAt(nowMs - DAY_MS, zone);
  const age = nowMs - atMs;

  if (format === "clock") {
    if (sameDay(parts, now)) {
      return clockOf(parts);
    }

    return sameDay(parts, yesterday)
      ? `yesterday ${clockOf(parts)}`
      : `${dateLabel(parts, now)} ${clockOf(parts)}`;
  }

  if (age < JUST_NOW_MS) {
    return "just now";
  }

  if (age < HOUR_MS) {
    return `${String(Math.max(1, Math.floor(age / MINUTE_MS)))}m ago`;
  }

  if (age < DAY_MS && sameDay(parts, now)) {
    return `${String(Math.floor(age / HOUR_MS))}h ago`;
  }

  if (sameDay(parts, yesterday)) {
    return "yesterday";
  }

  return age < DAY_MS
    ? `${String(Math.floor(age / HOUR_MS))}h ago`
    : dateLabel(parts, now);
};

export const formatDayClock = (
  atMs: number,
  zone: DateTime.TimeZone = LOCAL_ZONE
): string => {
  const parts = partsAt(atMs, zone);

  return `${clockOf(parts)} on ${monthDay(parts)}`;
};

export const formatFullTimestamp = (
  atMs: number,
  zone: DateTime.TimeZone = LOCAL_ZONE
): string => {
  const parts = partsAt(atMs, zone);

  return `${monthDay(parts)}, ${String(parts.year)}, ${clockOf(parts)}:${twoDigits(parts.second)}`;
};

export const formatElapsed = (durationMs: number): string => {
  const total = Math.max(0, Math.floor(durationMs / SECOND_MS));

  if (total < 60) {
    return `${String(total)}s`;
  }

  const minutes = Math.floor(total / 60);

  if (minutes < 60) {
    const seconds = total % 60;

    return seconds === 0
      ? `${String(minutes)}m`
      : `${String(minutes)}m ${String(seconds)}s`;
  }

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return rest === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${String(rest)}m`;
};

export const formatDurationMs = (durationMs: number): string => {
  if (durationMs < SECOND_MS) {
    return `${String(Math.max(0, Math.round(durationMs)))}ms`;
  }

  return durationMs < MINUTE_MS
    ? `${(durationMs / SECOND_MS).toFixed(1)}s`
    : formatElapsed(durationMs);
};
