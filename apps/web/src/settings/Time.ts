import { DateTime, Option } from "effect";

import type { ClientSettings } from "./ClientSettings.ts";

type TimestampFormat = ClientSettings["timestampFormat"];

const HOUR_12: Readonly<Record<TimestampFormat, Option.Option<boolean>>> = {
  locale: Option.none(),
  "12-hour": Option.some(true),
  "24-hour": Option.some(false),
};

export const formatDayTime = (
  at: DateTime.Utc,
  format: TimestampFormat = "locale"
): string =>
  DateTime.formatLocal(at, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    ...Option.match(HOUR_12[format], {
      onNone: () => ({}),
      onSome: (hour12) => ({ hour12 }),
    }),
  });

export const formatUsed = (used: Option.Option<number>): string =>
  Option.match(used, {
    onNone: () => "unknown",
    onSome: (fraction) => `${Math.round(fraction * 100)}%`,
  });
