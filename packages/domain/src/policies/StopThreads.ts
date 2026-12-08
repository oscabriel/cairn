import { Effect } from "effect";

import { RequestStop } from "../aggregates/Thread.ts";
import type { Thread } from "../aggregates/Thread.ts";
import { asSystem } from "../AsSystem.ts";
import type { ThreadId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";

export const stopThreadsAsSystem =
  (threads: Thread["Service"], name: string) =>
  (threadIds: ReadonlyArray<ThreadId>) =>
    Effect.forEach(
      threadIds,
      (threadId) =>
        threads.send(new RequestStop({ threadId, subagents: "stop" })).pipe(
          asSystem(name),
          Effect.asVoid,
          Effect.catchTags({
            ThreadNotFound: skipBecause("thread to stop is gone"),
            ThreadArchivedError: skipBecause("thread to stop is archived"),
            Forbidden: skipBecause("thread to stop is out of scope"),
          })
        ),
      { discard: true }
    );
