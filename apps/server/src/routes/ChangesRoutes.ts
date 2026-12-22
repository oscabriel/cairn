import { Thread } from "@cairn/domain/aggregates/Thread";
import { ThreadId } from "@cairn/domain/Ids";
import { ChangedFilesView } from "@cairn/domain/views/ChangedFilesView";
import {
  ChangesSummary,
  CommitList,
  FilePatch,
  ReviewSummary,
} from "@cairn/domain/wire/Changes";
import { Effect, Option, Result, Schema } from "effect";
import type { FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import {
  ChangesRefused,
  changesSummary,
  filePatch,
  parseDiffFrom,
  parseDiffTo,
} from "../workspace/CheckpointDiff.ts";
import type {
  ChangesRefusal,
  ChangesRequest,
} from "../workspace/CheckpointDiff.ts";
import {
  branchSummary,
  commitList,
  commitSummary,
  parseReviewScope,
  reviewPatch,
} from "../workspace/ReviewScopes.ts";
import type { ReviewScope } from "../workspace/ReviewScopes.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, queryOf, refuse } from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";
import { decodePathSegment } from "./TranscriptRoutes.ts";

export const CHANGES_ROUTE = /^\/api\/threads\/(?<threadId>[^/]+)\/changes$/u;

export const CHANGES_REFUSAL_STATUS: Readonly<Record<ChangesRefusal, number>> =
  {
    bad_request: 400,
    outside_folder: 403,
    no_checkpoint: 404,
    not_a_repository: 409,
    workspace_ignored: 409,
    git_failed: 503,
    unavailable: 503,
  };

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const encodeSummary = Schema.encodeSync(ChangesSummary);

const encodePatch = Schema.encodeSync(FilePatch);

const encodeReview = Schema.encodeSync(ReviewSummary);

const encodeCommits = Schema.encodeSync(CommitList);

const changesRefusal = (failure: ChangesRefused): Response =>
  refuse(
    CHANGES_REFUSAL_STATUS[failure.reason],
    failure.reason,
    failure.message
  );

const noFolder = (): Response =>
  refuse(
    409,
    "no_folder",
    "This thread has no folder on this brain. If it is still launching, wait, then open Changes again."
  );

const badRange = (): Response =>
  refuse(
    400,
    "bad_request",
    "Name the range with from=base, latest or a checkpoint number, and to=latest, worktree, tree:<id> or a checkpoint number."
  );

const badScope = (): Response =>
  refuse(
    400,
    "bad_request",
    "Name the scope with scope=branch, scope=commits or scope=commit&sha=<commit>."
  );

const requestOf = (request: Request): Option.Option<ChangesRequest> =>
  Option.all({
    from: parseDiffFrom(queryOf(request, "from")),
    to: parseDiffTo(queryOf(request, "to")),
  }).pipe(
    Option.map(({ from, to }) => ({
      from,
      to,
      ignoreWhitespace: Option.contains(
        queryOf(request, "whitespace"),
        "ignore"
      ),
    }))
  );

export const makeChangesRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const folders = yield* ThreadFolders;
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
  >();
  const guardThread = guardThreadWith(access);

  const viewOf = (threadId: ThreadId) =>
    access
      .run(
        Effect.gen(function* () {
          const views = yield* ChangedFilesView;

          return yield* views.get(Thread.ref(threadId));
        })
      )
      .pipe(
        Effect.catchTag("ConsistencyTimeout", () =>
          Effect.fail(
            new ChangesRefused({
              reason: "unavailable",
              message:
                "Reading this thread's checkpoints timed out. Nothing was changed; try again.",
            })
          )
        )
      );

  const baseOf = (threadId: ThreadId) =>
    access
      .run(
        Effect.gen(function* () {
          const threads = yield* Thread;
          const state = yield* threads.get(threadId);

          return state._tag === "Thread" &&
            state.workspace._tag === "GitWorktree"
            ? Option.some<string>(state.workspace.baseRef)
            : Option.none<string>();
        })
      )
      .pipe(Effect.orElseSucceed(() => Option.none<string>()));

  const review = (
    root: string,
    threadId: ThreadId,
    scope: ReviewScope,
    request: Request
  ): RouteEffect =>
    Effect.gen(function* () {
      const ignoreWhitespace = Option.contains(
        queryOf(request, "whitespace"),
        "ignore"
      );
      const path = queryOf(request, "path");

      const base = yield* baseOf(threadId);

      if (scope._tag === "Commits") {
        return json(encodeCommits(yield* commitList(root, base)));
      }

      if (Option.isSome(path)) {
        return json(
          encodePatch(
            yield* reviewPatch(root, scope, base, ignoreWhitespace, path.value)
          )
        );
      }

      return json(
        encodeReview(
          scope._tag === "Branch"
            ? yield* branchSummary(root, base, ignoreWhitespace)
            : yield* commitSummary(root, scope.sha, ignoreWhitespace)
        )
      );
    }).pipe(
      Effect.catchTag("ChangesRefused", (failure) =>
        Effect.succeed(changesRefusal(failure))
      ),
      Effect.provideContext(services)
    );

  const answer = (
    root: string,
    threadId: ThreadId,
    changes: ChangesRequest,
    path: Option.Option<string>
  ): RouteEffect =>
    Effect.gen(function* () {
      const view = yield* viewOf(threadId);

      return Option.isSome(path)
        ? json(
            encodePatch(
              yield* filePatch(root, threadId, view, changes, path.value)
            )
          )
        : json(
            encodeSummary(yield* changesSummary(root, threadId, view, changes))
          );
    }).pipe(
      Effect.catchTag("ChangesRefused", (failure) =>
        Effect.succeed(changesRefusal(failure))
      ),
      Effect.provideContext(services)
    );

  const changes = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          const folder = yield* folders.folderOf(threadId);

          if (Option.isNone(folder)) {
            return noFolder();
          }

          const scope = queryOf(request, "scope");

          if (Option.isSome(scope)) {
            const parsedScope = parseReviewScope(scope.value, (name) =>
              queryOf(request, name)
            );

            return Option.isNone(parsedScope)
              ? badScope()
              : yield* review(
                  folder.value,
                  threadId,
                  parsedScope.value,
                  request
                );
          }

          const parsed = requestOf(request);

          return Option.isNone(parsed)
            ? badRange()
            : yield* answer(
                folder.value,
                threadId,
                parsed.value,
                queryOf(request, "path")
              );
        })
      );
    });

  const handle: Route = (request, path) => {
    if (request.method !== "GET") {
      return Option.none();
    }

    const raw = CHANGES_ROUTE.exec(path)?.groups?.threadId;

    if (raw === undefined) {
      return Option.none();
    }

    const threadId = Option.fromNullishOr(raw).pipe(
      Option.flatMap(decodePathSegment),
      Option.flatMap(decodeThreadId)
    );

    return Option.some(
      Option.match(threadId, {
        onNone: () => Effect.succeed(notFound()),
        onSome: (id) => changes(request, id),
      })
    );
  };

  return handle;
});
