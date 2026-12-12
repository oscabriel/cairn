import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Order } from "effect";

import {
  DeleteChildThread,
  RunSettled,
  Thread,
  ThreadDeleted,
} from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import { WorkspacePort } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import { ThreadDetailView } from "../views/ThreadDetailView.ts";
import type { ThreadDetail } from "../views/ThreadDetailView.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ExecuteDelete extends Domain.Policy(
  "ExecuteDelete",
  { from: Thread, on: [ThreadDeleted, RunSettled] },
  {
    description:
      "Carry out a delete: delete each child thread in turn, whose own deletes reach their children, and discard the deleted thread's folder. The stop that came with the delete may still be ending its run, so the folder is discarded again when a deleted thread's run settles, taking what the run wrote while it stopped.",
  }
) {}

export const childrenToDelete = (
  detail: Option.Option<ThreadDetail>
): ReadonlyArray<ThreadId> =>
  Option.match(detail, {
    onNone: () => [],
    onSome: (view) =>
      view.children.map((child) => child.threadId).toSorted(Order.String),
  });

export const ExecuteDeleteLive = ExecuteDelete.toLayer(
  Effect.gen(function* () {
    const threads = yield* Thread;
    const details = yield* ThreadDetailView;
    const workspaces = yield* WorkspacePort;

    return Effect.fn("ExecuteDelete.handle")(function* ({ source, event }) {
      if (event._tag === "RunSettled") {
        const thread = yield* threads.get(source);

        if (thread._tag === "Thread" && thread.deleted) {
          yield* workspaces.discard(source.id);
        }

        return;
      }

      const detail = yield* details.get(source).pipe(Effect.orDie);

      yield* Effect.forEach(
        childrenToDelete(detail),
        (threadId) =>
          threads
            .send(new DeleteChildThread({ threadId }))
            .pipe(
              Effect.asVoid,
              Effect.catchTag(
                "ThreadNotFound",
                skipBecause("child thread to delete is gone")
              )
            ),
        { discard: true }
      );

      yield* workspaces.discard(source.id);

      yield* Effect.logInfo("deleted a thread").pipe(
        Effect.annotateLogs({ event: "thread_deleted", threadId: source.id })
      );
    });
  }),
  { retry: policyRetry }
);
