import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { ProjectRoots } from "../ports/ProjectRoots.ts";

export class ThreadFolders extends Context.Service<
  ThreadFolders,
  {
    folderOf(threadId: ThreadId): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/workspace/ThreadFolders") {
  static readonly layer = Layer.effect(
    ThreadFolders,
    Effect.gen(function* () {
      const access = yield* DomainAccess;
      const roots = yield* ProjectRoots;

      const recordOf = (threadId: ThreadId) =>
        access
          .run(
            Effect.gen(function* () {
              const threads = yield* Thread;
              const state = yield* threads.get(threadId);

              return state._tag === "Thread"
                ? Option.some<ThreadRecord>(state)
                : Option.none<ThreadRecord>();
            })
          )
          .pipe(Effect.orElseSucceed(() => Option.none<ThreadRecord>()));

      const folderOf = Effect.fn("ThreadFolders.folderOf")(function* (
        threadId: ThreadId
      ) {
        const record = yield* recordOf(threadId);

        if (Option.isNone(record)) {
          return Option.none<string>();
        }

        const { workspace, projectId } = record.value;

        if (Option.isSome(workspace.path)) {
          return Option.some<string>(workspace.path.value);
        }

        return workspace._tag === "ProjectCheckout"
          ? yield* roots.lookup(projectId)
          : Option.none<string>();
      });

      return ThreadFolders.of({ folderOf });
    })
  );
}
