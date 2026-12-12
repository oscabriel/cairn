import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";
import type { DateTime } from "effect";

import {
  existingThread,
  Thread,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import {
  hasUnseenResult,
  ThreadVisit,
  ThreadVisited,
} from "../aggregates/ThreadVisit.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandThreadFrom } from "../CommandAccess.ts";
import { ThreadId } from "../Ids.ts";

export class MarkThreadVisited extends Domain.Command(
  "MarkThreadVisited",
  {
    middleware: [AuthMiddleware],
    input: { threadId: ThreadId },
    events: [ThreadVisited],
    rejects: [ThreadNotFound, Forbidden],
  },
  {
    description:
      "Record that the user looked at a thread whose latest run settled since their last visit, which clears its unseen result on every device. Accepted with nothing recorded when nothing is unseen, so a device may send it on every open.",
  }
) {}

interface MarkThreadVisitedReads {
  readonly thread: Domain.Decision.Read<typeof Thread>;
  readonly visit: Domain.Decision.Read<typeof ThreadVisit>;
}

export class MarkThreadVisitedDecision extends Domain.Decision(
  MarkThreadVisited,
  {
    reads: { thread: Thread, visit: ThreadVisit },
    keyOf: (command) => ({
      thread: command.threadId,
      visit: command.threadId,
    }),
    decide: Effect.fn("MarkThreadVisited.decide")(function* (
      { thread, visit }: MarkThreadVisitedReads,
      command: MarkThreadVisited,
      context: { readonly now: DateTime.Utc }
    ) {
      const present = existingThread(thread.state, command.threadId);

      if (present._tag !== "Thread") {
        return yield* present;
      }

      yield* commandThreadFrom(present.origin);

      const { runId } = present.run;

      if (
        present.archived ||
        Option.isNone(runId) ||
        !hasUnseenResult(present, visit.state.lastVisitedAt)
      ) {
        return [];
      }

      return [
        visit.record(
          new ThreadVisited({ runId: runId.value, at: context.now })
        ),
      ];
    }),
  }
) {}
