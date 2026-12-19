import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import { threadFolderOf } from "@cairn/domain/Types";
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

      const folderOf = Effect.fn("ThreadFolders.folderOf")(function* (
        threadId: ThreadId
      ) {
        const thread = yield* access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            return yield* threads.get(threadId);
          })
        );

        if (thread._tag !== "Thread") {
          return Option.none<string>();
        }

        return threadFolderOf(
          thread,
          Option.isSome(thread.workspace.path)
            ? Option.none()
            : yield* roots.recorded(thread.projectId)
        );
      });

      return ThreadFolders.of({ folderOf });
    })
  );
}
