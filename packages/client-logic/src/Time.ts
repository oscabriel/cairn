import { DateTime } from "effect";

export const MINUTE_MS = 60_000;

export const HOUR_MS = 3_600_000;

export const DAY_MS = 86_400_000;

const relativeTimeUnitMs = (elapsedMs: number): number => {
  if (elapsedMs < HOUR_MS) {
    return MINUTE_MS;
  }

  return elapsedMs < DAY_MS ? HOUR_MS : DAY_MS;
};

export const relativeTimeElapsedMs = (
  at: DateTime.DateTime,
  nowMs: number
): number => {
  const elapsedMs = Math.max(0, nowMs - DateTime.toEpochMillis(at));
  const unitMs = relativeTimeUnitMs(elapsedMs);

  return Math.floor(elapsedMs / unitMs) * unitMs;
};

export const msUntilRelativeTimeChange = (
  at: DateTime.DateTime,
  nowMs: number
): number => {
  const atMs = DateTime.toEpochMillis(at);
  const elapsedMs = Math.max(0, nowMs - atMs);
  const unitMs = relativeTimeUnitMs(elapsedMs);
  const nextChangeMs = atMs + (Math.floor(elapsedMs / unitMs) + 1) * unitMs;

  return Math.min(nextChangeMs - nowMs, DAY_MS);
};

export interface RelativeTimeParts {
  readonly value: string;
  readonly suffix: "ago" | "";
}

export const formatRelativeElapsed = (elapsedMs: number): RelativeTimeParts => {
  const seconds = Math.floor(elapsedMs / 1000);

  if (seconds < 60) {
    return { value: "just now", suffix: "" };
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return { value: `${minutes}m`, suffix: "ago" };
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return { value: `${hours}h`, suffix: "ago" };
  }

  return { value: `${Math.floor(hours / 24)}d`, suffix: "ago" };
};

export const formatRelativeTimeLabel = (
  at: DateTime.DateTime,
  nowMs: number
): string => {
  const { value, suffix } = formatRelativeElapsed(
    relativeTimeElapsedMs(at, nowMs)
  );

  return suffix === "" ? value : `${value} ${suffix}`;
};

export const compactRelativeTimeLabel = (label: string): string => {
  if (label === "just now") {
    return "now";
  }

  return label.endsWith(" ago") ? label.slice(0, -4) : label;
};

export const formatSidebarAge = (
  at: DateTime.DateTime,
  nowMs: number
): string => compactRelativeTimeLabel(formatRelativeTimeLabel(at, nowMs));

export const formatWorkingDurationLabel = (elapsedMs: number): string => {
  const seconds = Number.isFinite(elapsedMs)
    ? Math.max(0, Math.floor(elapsedMs / 1000))
    : 0;

  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

export const formatDuration = (durationMs: number): string => {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return "0ms";
  }

  if (durationMs < 1000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }

  if (durationMs < 10_000) {
    const tenths = Math.round(durationMs / 100) / 10;

    return tenths >= 10 ? "10s" : `${tenths.toFixed(1)}s`;
  }

  const totalSeconds = Math.round(durationMs / 1000);

  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [
    hours > 0 ? `${hours}h` : "",
    minutes > 0 ? `${minutes}m` : "",
    seconds > 0 ? `${seconds}s` : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
};
