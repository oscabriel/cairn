import { BRIEF_EXPIRY_DAYS } from "@cairn/protocol/Subagents";
import { Context } from "effect";

const DAY_MILLIS = 24 * 60 * 60 * 1000;

export const BRIEF_TTL_MILLIS = BRIEF_EXPIRY_DAYS * DAY_MILLIS;

export const BriefTtl = Context.Reference<number>(
  "cairn/server/brain/BriefTtl",
  { defaultValue: () => BRIEF_TTL_MILLIS }
);
