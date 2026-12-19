import { DateTime, Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";

import {
  launchRunId,
  launchStopped,
  RecordRunState,
} from "../aggregates/Thread.ts";
import type { RunReport, Thread } from "../aggregates/Thread.ts";
import { ThreadId } from "../Ids.ts";
import type { HandFailed, HarnessFailed, WorkspaceFailed } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import { DisplayText } from "../Types.ts";
import type { RunFailureClass, RunOutcome, SpendReceipt } from "../Types.ts";

export const NO_SPEND_RECEIPT: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export type LaunchFailureReason =
  | WorkspaceFailed["reason"]
  | HarnessFailed["operation"]
  | "model_unavailable"
  | "peer_delegation_failed"
  | "hand_failed"
  | "read_only_worktree";

export interface LaunchFailure {
  readonly reason: LaunchFailureReason;
  readonly errorClass: RunFailureClass;
  readonly errorDetail: Option.Option<DisplayText>;
}

const WORKSPACE_FAILURE_TEXT: Readonly<
  Record<WorkspaceFailed["reason"], DisplayText>
> = {
  path_exists: DisplayText.make(
    "This thread's worktree folder is already taken by something that is not a git checkout. Move it away, then try again."
  ),
  not_a_repository: DisplayText.make(
    "The project's folder is missing or is not a git repository, so the brain could not prepare this thread's folder."
  ),
  base_ref_missing: DisplayText.make(
    "The branch this thread's worktree starts from is not in the project's repository."
  ),
  setup_failed: DisplayText.make("The project's worktree setup script failed."),
  io: DisplayText.make(
    "The brain could not read or write this thread's folder. Check that the project's folder is still there, then try again."
  ),
};

export const workspaceLaunchFailure = (
  error: WorkspaceFailed
): LaunchFailure => ({
  reason: error.reason,
  errorClass: "unknown",
  errorDetail: Option.orElse(error.detail, () =>
    Option.some(WORKSPACE_FAILURE_TEXT[error.reason])
  ),
});

export class ReadOnlyWorktreeRefused extends Schema.TaggedError<ReadOnlyWorktreeRefused>()(
  "ReadOnlyWorktreeRefused",
  { threadId: ThreadId }
) {}

export const readOnlyWorktreeFailure: LaunchFailure = {
  reason: "read_only_worktree",
  errorClass: "unknown",
  errorDetail: Option.some(
    DisplayText.make(
      "This subagent was made read only while it prepared, and a read-only subagent takes no worktree, because preparing one runs the project's setup script. No worktree was prepared. Start it again in the project's checkout, or in a wider mode for work that needs a worktree."
    )
  ),
};

export const harnessLaunchFailure = (error: HarnessFailed): LaunchFailure => ({
  reason: error.operation,
  errorClass: error.failureClass,
  errorDetail: Option.none(),
});

export const handLaunchFailure = (error: HandFailed): LaunchFailure => ({
  reason: "hand_failed",
  errorClass: "unknown",
  errorDetail: Option.some(error.detail),
});

export const launchSettledReport = (
  at: DateTime.Utc,
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass>,
  errorDetail: Option.Option<DisplayText>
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

  return Effect.fn("LaunchFailure.recordFailure")(function* (
    threadId: ThreadId,
    failure: LaunchFailure
  ) {
    yield* Effect.logWarning("thread launch failed").pipe(
      Effect.annotateLogs({
        event: "thread launch failed",
        threadId,
        reason: failure.reason,
        errorClass: failure.errorClass,
      })
    );
    yield* record(threadId, (at) => launchFailedReport(at, failure));
  });
};

export const recordLaunchStopped = (threads: Thread["Service"]) => {
  const record = recordLaunchSettled(threads);

  return (threadId: ThreadId) =>
    record(threadId, (at) =>
      launchSettledReport(at, "stopped", Option.none(), Option.none())
    );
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
