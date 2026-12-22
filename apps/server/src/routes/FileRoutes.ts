import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  ContentSearchResult,
  DirectoryListing,
  FileRead,
  PathSearchResult,
} from "@cairn/domain/wire/Files";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { ProjectRoots } from "../ports/ProjectRoots.ts";
import {
  clampContentLimit,
  ContentSearch,
} from "../workspace/ContentSearch.ts";
import type { ContentSearchRefused } from "../workspace/ContentSearch.ts";
import { FolderFiles } from "../workspace/FolderFiles.ts";
import type {
  FileRefusal,
  FolderFileRefused,
} from "../workspace/FolderFiles.ts";
import { clampLimit, PathSearch } from "../workspace/PathSearch.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, queryOf, refuse } from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";
import { decodePathSegment } from "./TranscriptRoutes.ts";

export const THREAD_FILES_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/files\/(?<action>read|list|search|contents)$/u;

export const PROJECT_FILES_ROUTE =
  /^\/api\/projects\/(?<projectId>[^/]+)\/files\/search$/u;

export const REFUSAL_STATUS: Readonly<Record<FileRefusal, number>> = {
  bad_path: 400,
  outside_folder: 403,
  not_found: 404,
  not_a_file: 409,
  not_a_directory: 409,
  not_servable: 415,
  too_large: 413,
  unreadable: 409,
};

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

const encodeRead = Schema.encodeSync(FileRead);

const encodeListing = Schema.encodeSync(DirectoryListing);

const encodeSearch = Schema.encodeSync(PathSearchResult);

const encodeContents = Schema.encodeSync(ContentSearchResult);

const contentRefusal = (failure: ContentSearchRefused): Response =>
  refuse(400, failure.reason, failure.message);

export const fileRefusal = (failure: FolderFileRefused): Response =>
  refuse(REFUSAL_STATUS[failure.reason], failure.reason, failure.message);

export const noFolder = (): Response =>
  refuse(
    409,
    "no_folder",
    "This thread has no folder on this brain. If it is still launching, wait, then open the file again."
  );

const requestedLimit = (request: Request): Option.Option<number> =>
  Option.flatMap(queryOf(request, "limit"), (raw) => {
    const value = Number(raw);

    return Number.isFinite(value) ? Option.some(value) : Option.none();
  });

const limitOf = (request: Request): number =>
  clampLimit(requestedLimit(request));

const flagOf = (request: Request, name: string): boolean =>
  Option.contains(queryOf(request, name), "1");

const segmentOf = <A>(
  raw: string | undefined,
  decode: (input: unknown) => Option.Option<A>
): Option.Option<A> =>
  Option.fromNullishOr(raw).pipe(
    Option.flatMap(decodePathSegment),
    Option.flatMap(decode)
  );

export const makeFileRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const roots = yield* ProjectRoots;
  const files = yield* FolderFiles;
  const search = yield* PathSearch;
  const contents = yield* ContentSearch;
  const folders = yield* ThreadFolders;
  const guardThread = guardThreadWith(access);

  const inFolder = (
    request: Request,
    threadId: ThreadId,
    use: (root: string) => RouteEffect
  ): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* guardThread(actor.success, threadId, () =>
        Effect.flatMap(folders.folderOf(threadId), (folder) =>
          Option.match(folder, {
            onNone: () => Effect.succeed(noFolder()),
            onSome: use,
          })
        )
      );
    });

  const read = (request: Request, threadId: ThreadId): RouteEffect =>
    inFolder(request, threadId, (root) =>
      Option.match(queryOf(request, "path"), {
        onNone: () =>
          Effect.succeed(
            refuse(
              400,
              "bad_request",
              "Name the file with ?path=, relative to the thread's folder or absolute inside it."
            )
          ),
        onSome: (requested) =>
          files.read(root, requested).pipe(
            Effect.map((found) => json(encodeRead(found))),
            Effect.catchTag("FolderFileRefused", (failure) =>
              Effect.succeed(fileRefusal(failure))
            )
          ),
      })
    );

  const list = (request: Request, threadId: ThreadId): RouteEffect =>
    inFolder(request, threadId, (root) =>
      files
        .list(
          root,
          Option.getOrElse(queryOf(request, "path"), () => "")
        )
        .pipe(
          Effect.map((listing) => json(encodeListing(listing))),
          Effect.catchTag("FolderFileRefused", (failure) =>
            Effect.succeed(fileRefusal(failure))
          )
        )
    );

  const whilePresent = (root: string, use: RouteEffect): RouteEffect =>
    files.directory(root, "").pipe(
      Effect.andThen(use),
      Effect.catchTag("FolderFileRefused", (failure) =>
        Effect.succeed(fileRefusal(failure))
      )
    );

  const searchIn = (request: Request, root: string): RouteEffect =>
    Effect.map(
      search.search(
        root,
        Option.getOrElse(queryOf(request, "q"), () => ""),
        limitOf(request)
      ),
      (found) => json(encodeSearch(found))
    );

  const searchThread = (request: Request, threadId: ThreadId): RouteEffect =>
    inFolder(request, threadId, (root) =>
      whilePresent(root, searchIn(request, root))
    );

  const searchContents = (request: Request, threadId: ThreadId): RouteEffect =>
    inFolder(request, threadId, (root) =>
      whilePresent(
        root,
        contents
          .search(root, {
            text: Option.getOrElse(queryOf(request, "q"), () => ""),
            caseSensitive: flagOf(request, "case"),
            wholeWord: flagOf(request, "word"),
            regex: flagOf(request, "regex"),
            limit: clampContentLimit(requestedLimit(request)),
          })
          .pipe(
            Effect.map((found) => json(encodeContents(found))),
            Effect.catchTag("ContentSearchRefused", (failure) =>
              Effect.succeed(contentRefusal(failure))
            )
          )
      )
    );

  const searchProject = (request: Request, projectId: ProjectId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const root = yield* roots.lookup(projectId);

      return Option.isNone(root)
        ? notFound()
        : yield* searchIn(request, root.value);
    });

  const handle: Route = (request, path) => {
    if (request.method !== "GET") {
      return Option.none();
    }

    const threadMatch = THREAD_FILES_ROUTE.exec(path)?.groups;

    if (threadMatch !== undefined) {
      const threadId = segmentOf(threadMatch.threadId, decodeThreadId);

      if (Option.isNone(threadId)) {
        return Option.some(Effect.succeed(notFound()));
      }

      if (threadMatch.action === "read") {
        return Option.some(read(request, threadId.value));
      }

      if (threadMatch.action === "contents") {
        return Option.some(searchContents(request, threadId.value));
      }

      return Option.some(
        threadMatch.action === "list"
          ? list(request, threadId.value)
          : searchThread(request, threadId.value)
      );
    }

    const projectId = segmentOf(
      PROJECT_FILES_ROUTE.exec(path)?.groups?.projectId,
      decodeProjectId
    );

    return Option.map(projectId, (id) => searchProject(request, id));
  };

  return handle;
});
