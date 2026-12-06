import { Schema } from "effect";

import { NonNegativeInt, ThreadId } from "./Ids.ts";

export const TurnDiffInput = Schema.Struct({
  threadId: ThreadId,
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (input) =>
      input.fromTurnCount <= input.toTurnCount ||
      "fromTurnCount must be less than or equal to toTurnCount",
    { identifier: "TurnDiffRange" }
  )
);

export type TurnDiffInput = typeof TurnDiffInput.Type;

export const FullDiffInput = Schema.Struct({
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.Boolean,
});

export type FullDiffInput = typeof FullDiffInput.Type;

export const ThreadDiff = Schema.Struct({
  threadId: ThreadId,
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
  diff: Schema.String,
});

export type ThreadDiff = typeof ThreadDiff.Type;
