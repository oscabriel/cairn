import { Effect, Option } from "effect";

import { liveThread } from "../aggregates/Thread.ts";
import type { Thread, ThreadRecord } from "../aggregates/Thread.ts";
import type { BrainId, ThreadId } from "../Ids.ts";
import { RequestId } from "../Ports.ts";
import type { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { isReadOnlyMode, READ_ONLY_MODE } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { stopThreadsAsSystem } from "./StopThreads.ts";

export interface PeerRestriction {
  readonly threadId: ThreadId;
  readonly brainId: BrainId;
}

export const readOnlyNotAppliedRequestId = (
  threadId: ThreadId,
  brainId: BrainId
): RequestId => RequestId.make(`read-only-not-applied:${threadId}:${brainId}`);

export const restrictOnPeer = (
  threads: Thread["Service"],
  peers: PeerDelegationPort["Service"],
  harness: PiHarnessPort["Service"],
  actor: string
) => {
  const stopThreads = stopThreadsAsSystem(threads, actor);

  const liveReadOnly = (threadId: ThreadId) =>
    threads.get(threadId).pipe(
      Effect.orDie,
      Effect.map((state): Option.Option<ThreadRecord> => {
        const live = liveThread(state, threadId);

        return live._tag === "Thread" && isReadOnlyMode(live.permissions.mode)
          ? Option.some(live)
          : Option.none();
      })
    );

  const stopAgainOnPeer = ({ threadId, brainId }: PeerRestriction) =>
    peers.stop(brainId, threadId, "keep").pipe(
      Effect.retry({
        schedule: policyRetry,
        while: (error) => error.retryable,
      }),
      Effect.catchTag("PeerDelegationFailed", (failure) =>
        Effect.logWarning(
          "the peer brain did not take the stop sent again for a thread it would not make read only"
        ).pipe(
          Effect.annotateLogs({
            event: "peer_stop_resend_failed",
            threadId,
            brainId,
            retryable: failure.retryable,
          })
        )
      )
    );

  return Effect.fn("RestrictOnPeer.restrict")(function* ({
    threadId,
    brainId,
  }: PeerRestriction) {
    const forwarded = yield* peers
      .setPermissions(brainId, {
        threadId,
        permissions: { mode: READ_ONLY_MODE, allow: [] },
      })
      .pipe(
        Effect.retry({
          schedule: policyRetry,
          while: (error) => error.retryable,
        }),
        Effect.as(true),
        Effect.catchTag("PeerDelegationFailed", (error) =>
          Effect.logWarning("the peer brain did not take read only").pipe(
            Effect.annotateLogs({
              event: "peer_read_only_refused",
              threadId,
              brainId,
              retryable: error.retryable,
            }),
            Effect.as(false)
          )
        )
      );

    if (forwarded) {
      return;
    }

    const thread = yield* liveReadOnly(threadId);

    if (Option.isNone(thread)) {
      yield* Effect.logInfo(
        "the thread is no longer a live read-only thread, so it is not stopped"
      ).pipe(
        Effect.annotateLogs({
          event: "peer_read_only_withdrawn",
          threadId,
          brainId,
        })
      );
      return;
    }

    yield* thread.value.stopRequested
      ? stopAgainOnPeer({ threadId, brainId })
      : stopThreads([threadId]);

    if (Option.isSome(thread.value.lineage)) {
      yield* harness
        .deliverNote({
          threadId: thread.value.lineage.value.parentThreadId,
          requestId: readOnlyNotAppliedRequestId(threadId, brainId),
          note: {
            _tag: "ReadOnlyNotApplied",
            childThreadId: threadId,
            brainId,
          },
          wake: false,
        })
        .pipe(
          Effect.retry({
            schedule: policyRetry,
            while: (error) => error.retryable,
          }),
          Effect.orDie
        );
    }
  });
};
