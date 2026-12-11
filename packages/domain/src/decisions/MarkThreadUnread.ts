import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  liveThread,
  Thread,
  ThreadArchivedError,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import {
  hasSettledResult,
  rewoundVisit,
  settledAfterVisit,
  ThreadMarkedUnread,
  ThreadVisit,
} from "../aggregates/ThreadVisit.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandThreadFrom } from "../CommandAccess.ts";
import { ThreadId } from "../Ids.ts";

export const CannotMarkUnreadReason = Schema.Literals([
  "no_settled_run",
  "has_parent",
]);

export class CannotMarkUnread extends Domain.Rejection(
  "CannotMarkUnread",
  { threadId: ThreadId, reason: CannotMarkUnreadReason },
  { httpApiStatus: 409 }
) {}

export class MarkThreadUnread extends Domain.Command(
  "MarkThreadUnread",
  {
    middleware: [AuthMiddleware],
    input: { threadId: ThreadId },
    events: [ThreadMarkedUnread],
    rejects: [ThreadNotFound, ThreadArchivedError, CannotMarkUnread, Forbidden],
  },
  {
    description:
      "Mark a project or scratch thread unread: its visit goes back to just before its latest run ended, so the run's result is unseen again on every device until the thread is opened. Refused for a thread whose run has not settled and for a thread with a parent, whose result reaches its parent instead.",
  }
) {}

interface MarkThreadUnreadReads {
  readonly thread: Domain.Decision.Read<typeof Thread>;
  readonly visit: Domain.Decision.Read<typeof ThreadVisit>;
}

export class MarkThreadUnreadDecision extends Domain.Decision(
  MarkThreadUnread,
  {
    reads: { thread: Thread, visit: ThreadVisit },
    keyOf: (command) => ({
      thread: command.threadId,
      visit: command.threadId,
    }),
    decide: Effect.fn("MarkThreadUnread.decide")(function* (
      { thread, visit }: MarkThreadUnreadReads,
      command: MarkThreadUnread
    ) {
      const live = liveThread(thread.state, command.threadId);

      if (live._tag !== "Thread") {
        return yield* live;
      }

      yield* commandThreadFrom(live.origin);

      if (Option.isSome(live.lineage)) {
        return yield* new CannotMarkUnread({
          threadId: command.threadId,
          reason: "has_parent",
        });
      }

      const { endedAt, runId } = live.run;

      if (
        !hasSettledResult(live.run) ||
        Option.isNone(endedAt) ||
        Option.isNone(runId)
      ) {
        return yield* new CannotMarkUnread({
          threadId: command.threadId,
          reason: "no_settled_run",
        });
      }

      return settledAfterVisit(live.run, visit.state.lastVisitedAt)
        ? []
        : [
            visit.record(
              new ThreadMarkedUnread({
                runId: runId.value,
                visitedAt: rewoundVisit(endedAt.value),
              })
            ),
          ];
    }),
  }
) {}
