import type { RunState } from "@cairn/domain/aggregates/Thread";
import {
  isNeverStarted,
  isOutcomeUnknown,
  runOnHand,
} from "@cairn/domain/RunOnHand";
import type {
  EarlierOutcome,
  LostLink,
  RunCorrection,
  RunOnHand,
} from "@cairn/domain/RunOnHand";
import type { SubagentHandSide } from "@cairn/domain/SubagentTools";
import type { RunFailureClass, RunOutcome } from "@cairn/domain/Types";
import { DateTime, Option } from "effect";

import type { Status } from "../kit/Badge.ts";
import { formatDayClock } from "./thread/TimeFormat.ts";

export type HandStanding =
  | "stopping"
  | "stopping_unreachable"
  | "link_lost"
  | "outcome_unknown"
  | "not_started"
  | "stopped";

const STANDING_STATUS: Readonly<Record<HandStanding, Status>> = {
  stopping: { tone: "working", mark: "busy", word: "Stopping" },
  stopping_unreachable: {
    tone: "waiting",
    mark: "warning",
    word: "Stopping, connection lost",
  },
  link_lost: { tone: "waiting", mark: "warning", word: "Connection lost" },
  outcome_unknown: {
    tone: "waiting",
    mark: "warning",
    word: "Outcome unknown",
  },
  not_started: { tone: "failed", mark: "failed", word: "Not started" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
};

export const standingStatus = (standing: HandStanding): Status =>
  STANDING_STATUS[standing];

const SHORT_WORD: Readonly<Partial<Record<HandStanding, string>>> = {
  stopping_unreachable: "Stopping",
  link_lost: "Link lost",
  outcome_unknown: "Unknown",
};

export const shortStandingWord = (standing: HandStanding): string =>
  SHORT_WORD[standing] ?? STANDING_STATUS[standing].word;

type PlacedRunState = Pick<RunState, "activity" | "errorClass" | "onHand">;

const isLive = ({ activity }: Pick<RunState, "activity">): boolean =>
  activity === "working" || activity === "preparing";

const liveStandingOf = (
  { linkLost, stop }: RunOnHand,
  stopRequested: boolean
): Option.Option<HandStanding> => {
  const stopping = stopRequested || stop === "requested";

  if (Option.isSome(linkLost)) {
    return Option.some(stopping ? "stopping_unreachable" : "link_lost");
  }

  return stopping ? Option.some("stopping") : Option.none();
};

const failedStandingOf = (
  run: PlacedRunState,
  placed: boolean
): Option.Option<HandStanding> => {
  if (
    isOutcomeUnknown(run) ||
    (placed &&
      run.onHand === undefined &&
      Option.contains(run.errorClass, "unknown"))
  ) {
    return Option.some("outcome_unknown");
  }

  return isNeverStarted(run) ? Option.some("not_started") : Option.none();
};

export const handStandingOf = (
  run: PlacedRunState,
  placed: boolean,
  stopRequested = false
): Option.Option<HandStanding> => {
  if (isLive(run)) {
    return Option.match(runOnHand(run), {
      onNone: () =>
        placed && stopRequested
          ? Option.some<HandStanding>("stopping")
          : Option.none(),
      onSome: (onHand) => liveStandingOf(onHand, stopRequested),
    });
  }

  if (run.activity === "stopped") {
    return placed ? Option.some("stopped") : Option.none();
  }

  return run.activity === "failed"
    ? failedStandingOf(run, placed)
    : Option.none();
};

const ACTIVITY_STATUS: Readonly<Record<RunState["activity"], Status>> = {
  preparing: { tone: "working", mark: "busy", word: "Preparing" },
  idle: { tone: "neutral", mark: "idle", word: "Resting" },
  working: { tone: "working", mark: "busy", word: "Working" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
};

export const activityStatus = (activity: RunState["activity"]): Status =>
  ACTIVITY_STATUS[activity];

export const asSubagentStatus = (
  status: Status,
  activity: RunState["activity"]
): Status => (activity === "idle" ? { ...status, word: "Finished" } : status);

export const sideStandingOf = ({
  activity,
  errorClass,
  standing,
}: SubagentHandSide): Option.Option<Status> =>
  Option.map(
    handStandingOf(
      {
        activity,
        errorClass,
        ...Option.match(standing, {
          onNone: () => ({}),
          onSome: (onHand) => ({ onHand }),
        }),
      },
      true
    ),
    standingStatus
  );

export const sideStatusOf = (side: SubagentHandSide): Status =>
  Option.getOrElse(sideStandingOf(side), () =>
    asSubagentStatus(activityStatus(side.activity), side.activity)
  );

const momentOf = (at: DateTime.Utc, zone?: DateTime.TimeZone): string =>
  formatDayClock(DateTime.toEpochMillis(at), zone);

const lostLinkText = (
  title: string,
  { asked, since }: LostLink,
  zone?: DateTime.TimeZone
): string =>
  `${title} has not answered since ${momentOf(since, zone)}. ${
    asked
      ? `Work may be continuing on ${title}; Cairn keeps trying.`
      : "Nothing has started there yet; Cairn keeps trying."
  }`;

const OUTCOME_WORD: Readonly<Record<RunOutcome, string>> = {
  completed: "finished",
  failed: "failed",
  stopped: "stopped",
};

export const earlierOutcomeWord = ({
  ending,
  outcome,
}: EarlierOutcome): string => {
  switch (ending) {
    case "unknown": {
      return "outcome unknown";
    }
    case "never_started": {
      return "not started";
    }
    case "confirmed": {
      return OUTCOME_WORD[outcome];
    }
    default: {
      return ending satisfies never;
    }
  }
};

export const NOTHING_RERUN_TEXT = "Nothing was run again.";

export const correctionText = (
  title: string,
  { at, was }: RunCorrection,
  zone?: DateTime.TimeZone
): string =>
  `First recorded as ${earlierOutcomeWord(was)}; ${title} answered at ${momentOf(at, zone)}. ${NOTHING_RERUN_TEXT}`;

const liveLines = (
  title: string,
  { linkLost, stop }: RunOnHand,
  zone?: DateTime.TimeZone
): ReadonlyArray<string> => [
  ...(stop === "requested"
    ? [`Waiting for ${title} to confirm the stop.`]
    : []),
  ...Option.toArray(
    Option.map(linkLost, (lost) => lostLinkText(title, lost, zone))
  ),
];

const settledLines = (
  title: string,
  { correction, leftover }: RunOnHand,
  zone?: DateTime.TimeZone
): ReadonlyArray<string> => [
  ...(leftover ? [`${title} has not confirmed this run ended.`] : []),
  ...Option.toArray(
    Option.map(correction, (made) => correctionText(title, made, zone))
  ),
];

export const handRunLines = (
  run: Pick<RunState, "activity" | "onHand">,
  title: string,
  zone?: DateTime.TimeZone
): ReadonlyArray<string> =>
  Option.match(runOnHand(run), {
    onNone: () => [],
    onSome: (onHand) =>
      isLive(run)
        ? liveLines(title, onHand, zone)
        : settledLines(title, onHand, zone),
  });

export const lostLinkDetail = (
  run: Pick<RunState, "onHand">
): Option.Option<string> =>
  Option.flatMap(runOnHand(run), ({ linkLost }) =>
    Option.map(linkLost, ({ detail }) => detail)
  );

export const isCorrected = (run: Pick<RunState, "onHand">): boolean =>
  Option.exists(runOnHand(run), ({ correction }) => Option.isSome(correction));

export const stopAskedThere = (run: Pick<RunState, "onHand">): boolean =>
  Option.exists(runOnHand(run), ({ stop }) => stop === "requested");

export const endedStandingOf = (
  settled: {
    readonly outcome: RunOutcome;
    readonly errorClass: Option.Option<RunFailureClass>;
    readonly handEnding: RunOnHand["ending"];
  },
  placed: boolean
): Option.Option<HandStanding> => {
  if (settled.outcome !== "failed") {
    return Option.none();
  }

  return Option.match(settled.handEnding, {
    onNone: () =>
      placed && Option.contains(settled.errorClass, "unknown")
        ? Option.some("outcome_unknown" as const)
        : Option.none(),
    onSome: (ending) => {
      if (ending === "unknown") {
        return Option.some("outcome_unknown" as const);
      }

      return ending === "never_started"
        ? Option.some("not_started" as const)
        : Option.none();
    },
  });
};
