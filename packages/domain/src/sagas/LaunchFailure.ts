import { DateTime, Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import { launchStopped, RecordRunState } from "../aggregates/Thread.ts";
import type { RunReport, Thread } from "../aggregates/Thread.ts";
import { RunId } from "../Ids.ts";
import type { ThreadId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";
import type { RunFailureClass, RunOutcome, SpendReceipt } from "../Types.ts";

export const NO_SPEND_RECEIPT: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export const launchRunId = (threadId: ThreadId): RunId => RunId.make(threadId);

export const launchSettledReport = (
  at: DateTime.Utc,
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass>
): RunReport => ({
  _tag: "Settled",
  at,
  outcome,
  errorClass,
  errorDetail: Option.none(),
  receipt: NO_SPEND_RECEIPT,
  continuedBy: Option.none(),
});

export const launchFailedReport = (
  at: DateTime.Utc,
  errorClass: RunFailureClass
): RunReport => launchSettledReport(at, "failed", Option.some(errorClass));

const recordLaunchSettled = (threads: Thread["Service"]) =>
  Effect.fn("LaunchFailure.recordSettled")(function* (
    threadId: ThreadId,
    outcome: RunOutcome,
    errorClass: Option.Option<RunFailureClass>
  ) {
    const at = yield* DateTime.now;

    yield* threads
      .send(
        new RecordRunState({
          threadId,
          runId: launchRunId(threadId),
          report: launchSettledReport(at, outcome, errorClass),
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

  return (threadId: ThreadId, errorClass: RunFailureClass) =>
    record(threadId, "failed", Option.some(errorClass));
};

export const recordLaunchStopped = (threads: Thread["Service"]) => {
  const record = recordLaunchSettled(threads);

  return (threadId: ThreadId) => record(threadId, "stopped", Option.none());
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
