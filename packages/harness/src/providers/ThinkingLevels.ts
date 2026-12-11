import { ThinkingLevel } from "@cairn/domain/Types";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { Schema } from "effect";

const isThinkingLevel = Schema.is(ThinkingLevel);

export const thinkingLevelsOf = (
  model: Model<Api>
): ReadonlyArray<ThinkingLevel> =>
  getSupportedThinkingLevels(model).filter(isThinkingLevel);
