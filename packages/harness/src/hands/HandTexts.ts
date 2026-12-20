import { machineText } from "@cairn/domain/HandStatus";
import { endingNotRecorded } from "@cairn/domain/RunOnHand";
import type {
  EarlierOutcome,
  HandEnding,
  RunCorrection,
  RunOnHand,
} from "@cairn/domain/RunOnHand";
import type {
  RunActivity,
  RunFailureClass,
  RunOutcome,
  Title,
} from "@cairn/domain/Types";
import { DateTime, Option } from "effect";

interface HandOutcome {
  readonly outcome: RunOutcome;
  readonly errorClass: Option.Option<RunFailureClass>;
  readonly ending: Option.Option<HandEnding>;
}

const failedText = (errorClass: Option.Option<RunFailureClass>): string =>
  Option.match(errorClass, {
    onNone: () => "failed",
    onSome: (known) =>
      known === "unknown" ? "failed, cause unknown" : `failed (${known})`,
  });

export const handOutcomeText = ({
  outcome,
  errorClass,
  ending,
}: HandOutcome): string => {
  const how = Option.getOrElse(ending, () =>
    endingNotRecorded({ outcome, errorClass })
  );

  if (how === "unknown") {
    return "outcome unknown";
  }

  if (how === "never_started") {
    return outcome === "stopped"
      ? "stopped before anything was started"
      : "nothing was started";
  }

  return outcome === "failed" ? failedText(errorClass) : outcome;
};

export const STAY_TEXT =
  "Do not move this work to this brain or to another machine unless the user says so.";

export const UNKNOWN_OUTCOME_ADVICE = `The work may or may not have happened there. Do not assume either, and do not run it again blindly: tell the user. ${STAY_TEXT}`;

export const NEVER_STARTED_TEXT = `Nothing was started for this run, so nothing ran there. ${STAY_TEXT}`;

export const NOTHING_RERUN_TEXT =
  "Nothing was run again to learn this, and this correction is no reason to run anything again.";

export const handEndingLines = (
  ending: Option.Option<HandEnding>
): ReadonlyArray<string> =>
  Option.match(ending, {
    onNone: () => [],
    onSome: (how) => {
      switch (how) {
        case "confirmed": {
          return [];
        }
        case "unknown": {
          return [UNKNOWN_OUTCOME_ADVICE];
        }
        case "never_started": {
          return [NEVER_STARTED_TEXT];
        }
        default: {
          return how satisfies never;
        }
      }
    },
  });

export const earlierOutcomeText = (was: EarlierOutcome): string =>
  handOutcomeText({ ...was, ending: Option.some(was.ending) });

const timeText = (at: DateTime.Utc): string => DateTime.formatIso(at);

const correctionText = (
  hand: string,
  { at, was }: RunCorrection,
  now: string
): string =>
  `Outcome corrected at ${timeText(at)}: it was first recorded as ${earlierOutcomeText(was)}, and ${hand} later said how it ended: ${now}. Nothing was run again.`;

export interface HandStanding {
  readonly activity: RunActivity;
  readonly errorClass: Option.Option<RunFailureClass>;
  readonly title: Option.Option<Title>;
  readonly onHand: RunOnHand;
}

const outcomeOfActivity = (activity: RunActivity): RunOutcome => {
  if (activity === "failed") {
    return "failed";
  }

  return activity === "stopped" ? "stopped" : "completed";
};

const isLive = (activity: RunActivity): boolean =>
  activity === "working" || activity === "preparing";

const settledText = ({ activity, errorClass, onHand }: HandStanding): string =>
  handOutcomeText({
    outcome: outcomeOfActivity(activity),
    errorClass,
    ending: onHand.ending,
  });

export const handActivityText = (
  standing: HandStanding
): Option.Option<string> => {
  const { activity, onHand } = standing;

  if (!isLive(activity)) {
    return Option.isNone(onHand.ending) ||
      (activity === "idle" && Option.contains(onHand.ending, "confirmed"))
      ? Option.none()
      : Option.some(settledText(standing));
  }

  const lost = Option.isSome(onHand.linkLost);

  if (onHand.stop === "requested") {
    return Option.some(
      lost
        ? "stop requested, not confirmed; link lost"
        : "stop requested, not confirmed"
    );
  }

  return lost ? Option.some("link lost") : Option.none();
};

const linkLines = (
  hand: string,
  { linkLost }: RunOnHand
): ReadonlyArray<string> =>
  Option.match(linkLost, {
    onNone: () => [],
    onSome: ({ since, detail, asked }) => [
      asked
        ? `${hand} cannot be reached since ${timeText(since)} (${detail}). The work may be going on there; Cairn catches up when it answers.`
        : `${hand} cannot be reached since ${timeText(since)} (${detail}), so nothing has started there yet. Cairn keeps trying.`,
    ],
  });

export const handStandingLines = (
  standing: HandStanding
): ReadonlyArray<string> => {
  const { activity, onHand, title } = standing;
  const hand = machineText(onHand.hand, title);

  if (isLive(activity)) {
    return [
      ...(onHand.stop === "requested"
        ? [
            `A stop was asked for, and ${hand} has not confirmed it, so its agent may still be working.`,
          ]
        : []),
      ...linkLines(hand, onHand),
    ];
  }

  return [
    ...handEndingLines(onHand.ending),
    ...(onHand.leftover
      ? [
          `${hand} has not confirmed the end, so the work may still be going on there. If it answers, Cairn stops what is left and corrects the outcome.`,
        ]
      : []),
    ...(onHand.stop === "requested"
      ? [`A stop was asked for and never confirmed by ${hand}.`]
      : []),
    ...Option.toArray(
      Option.map(onHand.correction, (correction) =>
        correctionText(hand, correction, settledText(standing))
      )
    ),
  ];
};
