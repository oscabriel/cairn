import { Effect, Option, Schema } from "effect";

import {
  DisplayText,
  handFolderOf,
  HandName,
  RunFailureClass,
  RunOutcome,
} from "./Types.ts";
import type { Workspace } from "./Types.ts";

export const HandEnding = Schema.Literals([
  "confirmed",
  "unknown",
  "never_started",
]);

export type HandEnding = typeof HandEnding.Type;

export const HandStop = Schema.Literals(["none", "requested", "confirmed"]);

export type HandStop = typeof HandStop.Type;

export const LostLink = Schema.Struct({
  since: Schema.DateTimeUtc,
  detail: DisplayText,
  asked: Schema.Boolean,
});

export type LostLink = typeof LostLink.Type;

export const RecordedOutcome = Schema.Struct({
  outcome: RunOutcome,
  errorClass: Schema.OptionFromNullOr(RunFailureClass),
  errorDetail: Schema.OptionFromNullOr(DisplayText),
});

export type RecordedOutcome = typeof RecordedOutcome.Type;

export const EarlierOutcome = Schema.Struct({
  ...RecordedOutcome.fields,
  ending: HandEnding,
  recordedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type EarlierOutcome = typeof EarlierOutcome.Type;

export const CorrectedEnding = HandEnding.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed("confirmed" as const))
);

export const RunCorrection = Schema.Struct({
  at: Schema.DateTimeUtc,
  was: EarlierOutcome,
});

export type RunCorrection = typeof RunCorrection.Type;

export const RunOnHand = Schema.Struct({
  hand: HandName,
  stop: HandStop,
  linkLost: Schema.OptionFromNullOr(LostLink),
  ending: Schema.OptionFromNullOr(HandEnding),
  leftover: Schema.Boolean,
  correction: Schema.OptionFromNullOr(RunCorrection),
});

export type RunOnHand = typeof RunOnHand.Type;

export const HandSettling = Schema.Struct({
  ending: HandEnding,
  leftover: Schema.Boolean,
});

export type HandSettling = typeof HandSettling.Type;

export const HandRunCloser = Schema.Literals(["hand", "removal"]);

export type HandRunCloser = typeof HandRunCloser.Type;

export const DeclinedResult = Schema.Struct({
  decision: Schema.Literal("declined"),
});

export const DECLINED_RESULT: typeof DeclinedResult.Type = {
  decision: "declined",
};

export const isDeclinedResult = Schema.is(DeclinedResult);

export const UnansweredWhy = Schema.Literals([
  "stopped",
  "lapsed",
  "withdrawn",
  "unasked",
]);

export type UnansweredWhy = typeof UnansweredWhy.Type;

export const UnansweredResult = Schema.Struct({
  decision: Schema.Literal("unanswered"),
  why: UnansweredWhy,
});

export type UnansweredResult = typeof UnansweredResult.Type;

export const isUnansweredResult = Schema.is(UnansweredResult);

export const openOnHand = (hand: HandName): RunOnHand => ({
  hand,
  stop: "none",
  linkLost: Option.none(),
  ending: Option.none(),
  leftover: false,
  correction: Option.none(),
});

export interface PlacedRun {
  readonly onHand?: RunOnHand;
}

export const runOnHand = (run: PlacedRun): Option.Option<RunOnHand> =>
  Option.fromUndefinedOr(run.onHand);

export const stopAsked = (thread: {
  readonly stopRequested: boolean;
  readonly run: PlacedRun;
}): boolean =>
  thread.stopRequested ||
  Option.exists(runOnHand(thread.run), ({ stop }) => stop === "requested");

export const endingNotRecorded = ({
  outcome,
  errorClass,
}: Pick<RecordedOutcome, "outcome" | "errorClass">): HandEnding =>
  outcome === "failed" && Option.contains(errorClass, "unknown")
    ? "unknown"
    : "confirmed";

export const placedOnHand = (workspace: Workspace): PlacedRun =>
  Option.match(handFolderOf(workspace), {
    onNone: () => ({}),
    onSome: ({ hand }) => ({ onHand: openOnHand(hand) }),
  });

const settledStop = (
  stop: HandStop,
  outcome: RunOutcome,
  ending: HandEnding
): HandStop => {
  if (outcome === "stopped") {
    return "confirmed";
  }

  return ending === "unknown" ? stop : "none";
};

export const settledOnHand = (
  onHand: RunOnHand,
  outcome: RunOutcome,
  { ending, leftover }: HandSettling
): RunOnHand => ({
  ...onHand,
  stop: settledStop(onHand.stop, outcome, ending),
  linkLost: Option.none(),
  ending: Option.some(ending),
  leftover,
});

export const correctedOnHand = (
  onHand: RunOnHand,
  outcome: RunOutcome,
  ending: HandEnding,
  correction: RunCorrection
): RunOnHand => ({
  ...onHand,
  stop: settledStop(onHand.stop, outcome, ending),
  ending: Option.some(ending),
  correction: Option.some(correction),
});

export const isOutcomeUnknown = (run: PlacedRun): boolean =>
  Option.exists(runOnHand(run), ({ ending }) =>
    Option.contains(ending, "unknown")
  );

export const isNeverStarted = (run: PlacedRun): boolean =>
  Option.exists(runOnHand(run), ({ ending }) =>
    Option.contains(ending, "never_started")
  );
