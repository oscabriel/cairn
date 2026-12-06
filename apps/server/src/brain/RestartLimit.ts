import { Context } from "effect";

export const RestartLimit = Context.Reference<number>(
  "cairn/server/brain/RestartLimit",
  { defaultValue: () => Number.POSITIVE_INFINITY }
);
