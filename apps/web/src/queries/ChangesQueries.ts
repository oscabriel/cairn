import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { ChangesSummary, FilePatch } from "@cairn/domain/wire/Changes";
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainCallFailed } from "./BrainCommands.ts";
import { BrainHttp } from "./BrainHttp.ts";
import { ChangesRange } from "./ChangesRange.ts";

export class ChangesQuery extends Query.Service<ChangesQuery>()(
  "cairn/web/ChangesQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      range: ChangesRange,
    },
    success: ChangesSummary,
    error: BrainCallFailed,
    staleTime: "5 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId, range }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.fetchChanges(target, threadId, range)
        );
    })
  );
}

export class FilePatchQuery extends Query.Service<FilePatchQuery>()(
  "cairn/web/FilePatchQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      range: ChangesRange,
      path: Schema.String,
    },
    success: FilePatch,
    error: BrainCallFailed,
    staleTime: "1 minute",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId, range, path }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.fetchFilePatch(target, threadId, range, path)
        );
    })
  );
}
