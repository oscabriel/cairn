import { BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  CommitList,
  FilePatch,
  ReviewSummary,
} from "@cairn/domain/wire/Changes";
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainCallFailed } from "./BrainCommands.ts";
import { BrainHttp } from "./BrainHttp.ts";
import { ReviewRange } from "./ReviewRange.ts";

export class ReviewQuery extends Query.Service<ReviewQuery>()(
  "cairn/web/ReviewQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      range: ReviewRange,
    },
    success: ReviewSummary,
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
          http.fetchReview(target, threadId, range)
        );
    })
  );
}

export class CommitsQuery extends Query.Service<CommitsQuery>()(
  "cairn/web/CommitsQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
    },
    success: CommitList,
    error: BrainCallFailed,
    staleTime: "5 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.fetchCommits(target, threadId)
        );
    })
  );
}

export class ReviewPatchQuery extends Query.Service<ReviewPatchQuery>()(
  "cairn/web/ReviewPatchQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      range: ReviewRange,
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
          http.fetchReviewPatch(target, threadId, range, path)
        );
    })
  );
}
