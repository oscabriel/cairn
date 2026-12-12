import { existingThread, Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { Actor } from "@cairn/domain/Auth";
import { mayCommandThreadFrom } from "@cairn/domain/CommandAccess";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { TrimmedNonEmptyString } from "@cairn/domain/Types";
import type { Title } from "@cairn/domain/Types";
import { EarlierThreadsView } from "@cairn/domain/views/EarlierThreadsQuery";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import {
  ThreadReader,
  ThreadReadRefused,
  ThreadReadsUnavailable,
} from "@cairn/harness/tools/ThreadReadTools";
import type {
  FoundThread,
  ListedThread,
  ThreadListRequest,
  ThreadPlace,
  ThreadReadOperation,
  ThreadReadRequest,
  ThreadSearchRequest,
} from "@cairn/harness/tools/ThreadReadTools";
import { pageOf } from "@cairn/harness/transcript/ThreadPages";
import { Context, DateTime, Effect, Layer, Option, Order } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { HarnessAccess } from "./HarnessAccess.ts";
import { THREAD_SEARCH_MAX_LIMIT, ThreadSearch } from "./ThreadSearch.ts";

type ThreadEntries = Effect.Success<
  ReturnType<PiHarness["Service"]["readEntries"]>
>;

const READER_ACTOR: Actor = {
  _tag: "System",
  name: TrimmedNonEmptyString.make("thread-read-tools"),
};

interface Caller {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly actor: Actor;
}

interface ProjectFacts {
  readonly title: Option.Option<Title>;
  readonly projectThreadId: Option.Option<ThreadId>;
  readonly earlierThreadIds: ReadonlyArray<ThreadId>;
  readonly threadIds: ReadonlyArray<ThreadId>;
}

const NO_PROJECT_FACTS: ProjectFacts = {
  title: Option.none(),
  projectThreadId: Option.none(),
  earlierThreadIds: [],
  threadIds: [],
};

const actorOf = (record: ThreadRecord): Actor =>
  Option.match(record.origin, {
    onNone: () => READER_ACTOR,
    onSome: (brainId): Actor => ({ _tag: "PeerBrain", brainId }),
  });

const lastActivityOf = (record: ThreadRecord): DateTime.Utc => {
  let latest = record.requestedAt;

  for (const at of [record.run.startedAt, record.run.endedAt]) {
    if (Option.isSome(at)) {
      latest = DateTime.max(latest, at.value);
    }
  }

  return latest;
};

const placeOf = (
  threadId: ThreadId,
  record: ThreadRecord,
  facts: ProjectFacts
): ThreadPlace =>
  Option.match(record.lineage, {
    onSome: (lineage): ThreadPlace => lineage.relation,
    onNone: (): ThreadPlace => {
      if (Option.contains(facts.projectThreadId, threadId)) {
        return "project_thread";
      }

      return facts.earlierThreadIds.includes(threadId)
        ? "earlier_project_thread"
        : "top_level";
    },
  });

const listedOf = (
  threadId: ThreadId,
  record: ThreadRecord,
  facts: ProjectFacts,
  caller: ThreadId
): ListedThread => ({
  threadId,
  title: record.title,
  place: placeOf(threadId, record, facts),
  parentThreadId: Option.map(
    record.lineage,
    (lineage) => lineage.parentThreadId
  ),
  activity: record.run.activity,
  archived: record.archived,
  model: record.model,
  lastActivityAt: lastActivityOf(record),
  isCaller: threadId === caller,
});

const newestFirst = Order.combine(
  Order.mapInput(
    Order.flip(DateTime.Order),
    (thread: ListedThread) => thread.lastActivityAt
  ),
  Order.mapInput(Order.String, (thread: ListedThread) => thread.threadId)
);

const foldedTitle = (text: string): string =>
  text.normalize("NFC").toLocaleLowerCase();

const titleHolds = (thread: ListedThread, filter: Option.Option<string>) =>
  Option.match(filter, {
    onNone: () => true,
    onSome: (text) =>
      Option.exists(thread.title, (title) =>
        foldedTitle(title).includes(foldedTitle(text))
      ),
  });

const readable = (caller: Caller, record: ThreadRecord) =>
  !record.deleted &&
  record.projectId === caller.projectId &&
  mayCommandThreadFrom(caller.actor, record.origin);

const unavailable =
  (operation: ThreadReadOperation, retryable: boolean) => (cause: unknown) =>
    Effect.fail(new ThreadReadsUnavailable({ operation, retryable, cause }));

export const ThreadReaderLive = Layer.effect(
  ThreadReader,
  Effect.gen(function* () {
    const access = yield* DomainAccess;
    const harnessAccess = yield* HarnessAccess;
    const scope = yield* Effect.scope;

    const searcher = yield* Effect.cached(
      Effect.gen(function* () {
        const pi = yield* harnessAccess.harness;
        const built = yield* Layer.buildWithScope(
          ThreadSearch.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(DomainAccess, access),
                Layer.succeed(PiHarness, pi)
              )
            )
          ),
          scope
        );

        return Context.get(built, ThreadSearch);
      })
    );

    const callerOf = (threadId: ThreadId) =>
      access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;
          const found = existingThread(yield* threads.get(threadId), threadId);

          if (found._tag !== "Thread") {
            return yield* new ThreadReadRefused({
              threadId,
              reason: "caller_unknown",
            });
          }

          return {
            threadId,
            projectId: found.projectId,
            actor: actorOf(found),
          } satisfies Caller;
        })
      );

    const factsOf = (projectId: ProjectId) =>
      access.run(
        Effect.gen(function* () {
          const sidebarView = yield* ShellSidebarView;
          const earlierView = yield* EarlierThreadsView;
          const sidebar = yield* sidebarView.get(BRAIN_KEY);
          const history = yield* earlierView.get(projectId);

          return Option.match(sidebar, {
            onNone: () => NO_PROJECT_FACTS,
            onSome: (shown): ProjectFacts => {
              const project = shown.projects.find(
                (each) => each.projectId === projectId
              );
              const earlier = Option.match(history, {
                onNone: () => [],
                onSome: (held) =>
                  held.topLevel.map((thread) => thread.threadId),
              });

              return {
                title: Option.map(
                  Option.fromUndefinedOr(project),
                  (each) => each.title
                ),
                projectThreadId: Option.flatMap(
                  Option.fromUndefinedOr(project),
                  (each) => each.projectThreadId
                ),
                earlierThreadIds: project?.earlierThreadIds ?? [],
                threadIds: [
                  ...new Set([
                    ...shown.threads
                      .filter((thread) => thread.projectId === projectId)
                      .map((thread) => thread.threadId),
                    ...earlier,
                  ]),
                ],
              };
            },
          });
        })
      );

    const listChecked = Effect.fn("ThreadReader.listChecked")(function* (
      request: ThreadListRequest
    ) {
      const caller = yield* callerOf(request.callerThreadId);
      const facts = yield* factsOf(caller.projectId);
      const records = yield* access.run(
        Effect.gen(function* () {
          const index = yield* ThreadIndexView;

          return yield* Effect.forEach(facts.threadIds, (threadId) =>
            Effect.map(index.get(Thread.ref(threadId)), (state) =>
              Option.flatMap(state, (found) =>
                found._tag === "Thread" && readable(caller, found)
                  ? Option.some(
                      listedOf(threadId, found, facts, caller.threadId)
                    )
                  : Option.none()
              )
            )
          );
        })
      );
      const matching = records
        .flatMap((record) => Option.toArray(record))
        .filter(
          (thread) =>
            (request.includeSubagents ||
              Option.isNone(thread.parentThreadId)) &&
            titleHolds(thread, request.titleContains)
        )
        .toSorted(newestFirst);

      return {
        projectId: caller.projectId,
        projectTitle: facts.title,
        threads: matching.slice(request.cursor, request.cursor + request.limit),
        cursor: request.cursor,
        total: matching.length,
      };
    });

    const entriesOf = (threadId: ThreadId) =>
      Effect.flatMap(harnessAccess.harness, (pi) =>
        pi.readEntries(threadId).pipe(
          Effect.catchTags({
            ThreadNotOpen: () => Effect.succeed<ThreadEntries>([]),
            PiDurableError: unavailable("read", true),
          })
        )
      );

    const readChecked = Effect.fn("ThreadReader.readChecked")(function* (
      request: ThreadReadRequest
    ) {
      const caller = yield* callerOf(request.callerThreadId);
      const target = yield* access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;

          return existingThread(
            yield* threads.get(request.threadId),
            request.threadId
          );
        })
      );

      if (
        target._tag !== "Thread" ||
        !mayCommandThreadFrom(caller.actor, target.origin)
      ) {
        return yield* new ThreadReadRefused({
          threadId: request.threadId,
          reason: "not_found",
        });
      }

      if (target.projectId !== caller.projectId) {
        return yield* new ThreadReadRefused({
          threadId: request.threadId,
          reason: "other_project",
        });
      }

      const facts = yield* factsOf(caller.projectId);
      const entries = yield* entriesOf(request.threadId);

      return {
        thread: listedOf(request.threadId, target, facts, caller.threadId),
        page: pageOf(entries, request.page),
      };
    });

    const searchChecked = Effect.fn("ThreadReader.searchChecked")(function* (
      request: ThreadSearchRequest
    ) {
      const caller = yield* callerOf(request.callerThreadId);
      const search = yield* searcher;
      const result = yield* search.search(caller.actor, {
        query: request.query,
        limit: THREAD_SEARCH_MAX_LIMIT,
      });
      const ours = result.hits.filter(
        (hit) => hit.projectId === caller.projectId
      );

      return {
        hits: ours.slice(0, request.limit).map((hit): FoundThread => ({
          threadId: hit.threadId,
          title: hit.title,
          titleMatch: hit.titleMatch,
          message: Option.map(hit.message, (message) => ({
            position: message.offset,
            source: message.source,
            snippet: message.snippet,
            matchingMessages: message.matchingMessages,
          })),
        })),
        more: ours.length > request.limit,
        partial: result.partial,
      };
    });

    return ThreadReader.of({
      list: (request) =>
        listChecked(request).pipe(
          Effect.catchTags({ ConsistencyTimeout: unavailable("list", true) }),
          Effect.catchDefect(unavailable("list", false))
        ),
      read: (request) =>
        readChecked(request).pipe(
          Effect.catchTags({ ConsistencyTimeout: unavailable("read", true) }),
          Effect.catchDefect(unavailable("read", false))
        ),
      search: (request) =>
        searchChecked(request).pipe(
          Effect.catchTags({
            ThreadSearchFailed: unavailable("search", true),
          }),
          Effect.catchDefect(unavailable("search", false))
        ),
    });
  })
);
