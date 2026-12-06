import type { ThreadShell } from "@cairn/protocol/Shell";
import { Array, DateTime, Option } from "effect";

import { MINUTE_MS } from "./Time.ts";

export type SnoozeInput = Pick<
  ThreadShell,
  | "activity"
  | "pendingRuntimeRequest"
  | "latestUserMessageAt"
  | "latestRunRequestedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "updatedAt"
  | "snoozedUntil"
  | "snoozedAt"
  | "subagents"
>;

export const QUEUED_TURN_START_GRACE_MS = 2 * MINUTE_MS;

const millis = DateTime.toEpochMillis;

export const hasQueuedTurnStart = (
  thread: SnoozeInput,
  now: DateTime.Utc
): boolean => {
  if (thread.activity === "preparing") {
    return true;
  }

  if (thread.activity === "failed") {
    return false;
  }

  return Option.match(thread.latestUserMessageAt, {
    onNone: () => false,
    onSome: (messageAt) =>
      Math.abs(millis(now) - millis(messageAt)) <= QUEUED_TURN_START_GRACE_MS &&
      Array.every(
        Array.getSomes([
          thread.latestRunRequestedAt,
          thread.latestRunStartedAt,
          thread.latestRunCompletedAt,
        ]),
        (runAt) => millis(runAt) < millis(messageAt)
      ),
  });
};

const failedSinceSnooze = (thread: SnoozeInput): boolean =>
  thread.activity === "failed" &&
  Option.match(thread.snoozedAt, {
    onNone: () => true,
    onSome: (snoozedAt) =>
      Option.exists(thread.latestRunCompletedAt, (failedAt) =>
        DateTime.isGreaterThan(failedAt, snoozedAt)
      ),
  });

const failureWakeAt = (thread: SnoozeInput): Option.Option<DateTime.Utc> =>
  failedSinceSnooze(thread) ? thread.latestRunCompletedAt : Option.none();

const subagentAsks = (thread: SnoozeInput): boolean =>
  thread.subagents.asking > 0;

export const threadRaisedHandWhileSnoozed = (thread: SnoozeInput): boolean =>
  Option.isSome(thread.pendingRuntimeRequest) ||
  subagentAsks(thread) ||
  failedSinceSnooze(thread);

export const effectiveSnoozed = (
  thread: SnoozeInput,
  now: DateTime.Utc
): boolean =>
  Option.exists(thread.snoozedUntil, (wakeAt) =>
    DateTime.isGreaterThan(wakeAt, now)
  ) && !threadRaisedHandWhileSnoozed(thread);

export const threadWokeAt = (
  thread: SnoozeInput,
  now: DateTime.Utc
): Option.Option<DateTime.Utc> =>
  Option.flatMap(thread.snoozedUntil, (wakeAt) => {
    if (threadRaisedHandWhileSnoozed(thread)) {
      return Option.orElse(failureWakeAt(thread), () =>
        Option.orElse(
          Option.map(
            thread.pendingRuntimeRequest,
            (request) => request.createdAt
          ),
          () => thread.snoozedAt
        )
      );
    }

    return DateTime.isLessThanOrEqualTo(wakeAt, now)
      ? Option.some(wakeAt)
      : Option.none();
  });
