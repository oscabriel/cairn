import { Schema } from "effect";

import { NonNegativeInt, PositiveInt } from "./Ids.ts";
import { ModelRef } from "./Models.ts";
import { Budget } from "./Spend.ts";

export const ServerSettings = Schema.Struct({
  autoSettleDays: NonNegativeInt.check(Schema.isLessThanOrEqualTo(365)),
  titleModel: Schema.OptionFromNullOr(ModelRef),
  bridgeEnabled: Schema.Boolean,
  bridgeGenerationCap: PositiveInt.check(Schema.isLessThanOrEqualTo(16)),
  defaultBudget: Budget,
});

export type ServerSettings = typeof ServerSettings.Type;

export const SettingsPatch = Schema.Struct({
  autoSettleDays: Schema.OptionFromOptionalKey(
    ServerSettings.fields.autoSettleDays
  ),
  titleModel: Schema.OptionFromOptionalKey(ServerSettings.fields.titleModel),
  bridgeEnabled: Schema.OptionFromOptionalKey(Schema.Boolean),
  bridgeGenerationCap: Schema.OptionFromOptionalKey(
    ServerSettings.fields.bridgeGenerationCap
  ),
  defaultBudget: Schema.OptionFromOptionalKey(Budget),
});

export type SettingsPatch = typeof SettingsPatch.Type;
