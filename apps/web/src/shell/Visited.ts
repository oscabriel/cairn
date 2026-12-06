import { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { DateTime, Option, Schema } from "effect";

export const VISIT_THROTTLE_MS = 3000;

export const VisitState = Schema.Option(
  Schema.Struct({ threadId: ThreadId, sentAtMs: Schema.Finite })
);

export type VisitState = typeof VisitState.Type;

export interface PlannedVisit {
  readonly state: VisitState;
  readonly visit: Option.Option<{
    readonly threadId: ThreadId;
    readonly at: DateTime.Utc;
  }>;
}

const needsVisit = (thread: ThreadShell, now: DateTime.Utc): boolean =>
  Option.exists(thread.latestRunCompletedAt, (completedAt) =>
    Option.match(thread.lastVisitedAt, {
      onNone: () => DateTime.isLessThanOrEqualTo(completedAt, now),
      onSome: (visitedAt) => DateTime.isGreaterThan(completedAt, visitedAt),
    })
  );

export const planVisit = (
  state: VisitState,
  openThread: Option.Option<ThreadShell>,
  now: DateTime.Utc
): PlannedVisit => {
  const nowMs = DateTime.toEpochMillis(now);

  return Option.match(openThread, {
    onNone: () => ({ state: Option.none(), visit: Option.none() }),
    onSome: (thread) => {
      const isNewThread = !Option.exists(
        state,
        (last) => last.threadId === thread.id
      );

      const throttled = Option.exists(
        state,
        (last) =>
          last.threadId === thread.id &&
          nowMs - last.sentAtMs < VISIT_THROTTLE_MS
      );

      if (isNewThread || (!throttled && needsVisit(thread, now))) {
        return {
          state: Option.some({ threadId: thread.id, sentAtMs: nowMs }),
          visit: Option.some({
            threadId: thread.id,
            at: Option.match(thread.latestRunCompletedAt, {
              onNone: () => now,
              onSome: (completedAt) => DateTime.max(now, completedAt),
            }),
          }),
        };
      }

      return { state, visit: Option.none() };
    },
  });
};
