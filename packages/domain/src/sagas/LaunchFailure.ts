import { DateTime, Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import {
  launchRunId,
  launchStopped,
  RecordRunState,
} from "../aggregates/Thread.ts";
import type { RunReport, Thread } from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";
import type {
  DisplayText,
  RunFailureClass,
  RunOutcome,
  SpendReceipt,
} from "../Types.ts";

export const NO_SPEND_RECEIPT: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export interface LaunchFailure {
  readonly errorClass: RunFailureClass;
  readonly errorDetail: Option.Option<DisplayText>;
}

export const launchSettledReport = (
  at: DateTime.Utc,
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass>,
  errorDetail: Option.Option<DisplayText> = Option.none()
): RunReport => ({
  _tag: "Settled",
  at,
  outcome,
  errorClass,
  errorDetail,
  receipt: NO_SPEND_RECEIPT,
  continuedBy: Option.none(),
});

export const launchFailedReport = (
  at: DateTime.Utc,
  failure: LaunchFailure
): RunReport =>
  launchSettledReport(
    at,
    "failed",
    Option.some(failure.errorClass),
    failure.errorDetail
  );

const recordLaunchSettled = (threads: Thread["Service"]) =>
  Effect.fn("LaunchFailure.recordSettled")(function* (
    threadId: ThreadId,
    report: (at: DateTime.Utc) => RunReport
  ) {
    const at = yield* DateTime.now;

    yield* threads
      .send(
        new RecordRunState({
          threadId,
          runId: launchRunId(threadId),
          report: report(at),
        })
      )
      .pipe(
        Effect.asVoid,
        Effect.catchTag(
          "ThreadNotFound",
          skipBecause("launch settlement not recorded")
        )
      );
  });

export const recordLaunchFailure = (threads: Thread["Service"]) => {
  const record = recordLaunchSettled(threads);

  return (threadId: ThreadId, failure: LaunchFailure) =>
    record(threadId, (at) => launchFailedReport(at, failure));
};

export const recordLaunchStopped = (threads: Thread["Service"]) => {
  const record = recordLaunchSettled(threads);

  return (threadId: ThreadId) =>
    record(threadId, (at) => launchSettledReport(at, "stopped", Option.none()));
};

export const launchStillWanted = (
  threads: Thread["Service"],
  threadId: ThreadId,
  step: string
) =>
  Activity.make({
    name: `still-wanted-${step}`,
    success: Schema.Boolean,
    execute: threads
      .get(threadId)
      .pipe(
        Effect.map((state) => state._tag === "Thread" && !launchStopped(state))
      ),
  });
