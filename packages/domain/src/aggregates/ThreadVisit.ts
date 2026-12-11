import * as Domain from "@alchemy.run/domain";
import { DateTime, Duration, Option, Schema } from "effect";

import { RunId, ThreadId } from "../Ids.ts";
import type { ThreadLineage } from "../Types.ts";
import type { RunState } from "./Thread.ts";

export const ThreadVisitState = Schema.Struct({
  lastVisitedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ThreadVisitState = typeof ThreadVisitState.Type;

export class ThreadVisited extends Domain.Event("ThreadVisited", {
  runId: RunId,
  at: Schema.DateTimeUtc,
}) {}

export class ThreadMarkedUnread extends Domain.Event("ThreadMarkedUnread", {
  runId: RunId,
  visitedAt: Schema.DateTimeUtc,
}) {}

export const UNREAD_REWIND = Duration.millis(1);

export const hasSettledResult = (run: RunState): boolean =>
  (run.activity === "idle" || run.activity === "failed") &&
  Option.isSome(run.endedAt) &&
  Option.isSome(run.runId);

export const settledAfterVisit = (
  run: RunState,
  lastVisitedAt: Option.Option<DateTime.Utc>
): boolean =>
  hasSettledResult(run) &&
  Option.exists(run.endedAt, (endedAt) =>
    Option.match(lastVisitedAt, {
      onNone: () => true,
      onSome: (visitedAt) => DateTime.isGreaterThan(endedAt, visitedAt),
    })
  );

export interface VisitedThread {
  readonly lineage: Option.Option<ThreadLineage>;
  readonly run: RunState;
}

export const hasUnseenResult = (
  thread: VisitedThread,
  lastVisitedAt: Option.Option<DateTime.Utc>
): boolean =>
  Option.isNone(thread.lineage) && settledAfterVisit(thread.run, lastVisitedAt);

export const rewoundVisit = (endedAt: DateTime.Utc): DateTime.Utc =>
  DateTime.subtractDuration(endedAt, UNREAD_REWIND);

export class ThreadVisit extends Domain.Aggregate(
  "ThreadVisit",
  {
    id: ThreadId,
    state: ThreadVisitState,
    initial: { lastVisitedAt: Option.none() },
    events: [ThreadVisited, ThreadMarkedUnread],
    evolve: {
      ThreadVisited: (_visit, event) => ({
        lastVisitedAt: Option.some(event.at),
      }),
      ThreadMarkedUnread: (_visit, event) => ({
        lastVisitedAt: Option.some(event.visitedAt),
      }),
    },
  },
  {
    description:
      "When the user last looked at one thread, kept apart from the thread's own stream: a visit after its run settled clears its unseen result on every device, and Mark unread rewinds it to just before that run ended.",
  }
) {}
