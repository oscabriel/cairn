import { Schema } from "effect";

import { DisplayText, TrimmedNonEmptyString } from "./Ids.ts";

export const UsedFraction = Schema.OptionFromNullOr(
  Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
);

export const PlanWindow = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: DisplayText,
  used: UsedFraction,
  resetsAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  exhausted: Schema.Boolean,
});

export type PlanWindow = typeof PlanWindow.Type;

export const UsageReading = Schema.Literals([
  "read",
  "unreadable",
  "unsupported",
]);

export type UsageReading = typeof UsageReading.Type;

export const ProviderUsage = Schema.Struct({
  provider: TrimmedNonEmptyString,
  reading: UsageReading,
  windows: Schema.Array(PlanWindow),
  checkedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ProviderUsage = typeof ProviderUsage.Type;

export const UsageSnapshot = Schema.Struct({
  providers: Schema.Array(ProviderUsage),
});

export type UsageSnapshot = typeof UsageSnapshot.Type;
