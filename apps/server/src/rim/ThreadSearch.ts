import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { Actor } from "@cairn/domain/Auth";
import { mayCommandThreadFrom } from "@cairn/domain/CommandAccess";
import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import { EarlierThreadsView } from "@cairn/domain/views/EarlierThreadsQuery";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { projectEntry } from "@cairn/harness/transcript/TranscriptProjection";
import {
  countOccurrences,
  needleOf,
  searchableTextOf,
} from "@cairn/harness/transcript/TranscriptSearch";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Order,
  Schema,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const THREAD_SEARCH_QUERY_MIN = 2;

export const THREAD_SEARCH_QUERY_MAX = 200;

export const THREAD_SEARCH_DEFAULT_LIMIT = 20;

export const THREAD_SEARCH_MAX_LIMIT = 50;

export const SNIPPET_LENGTH = 200;

export const SNIPPET_LEAD = 24;

export const ThreadSearchQuery = Schema.Trim.check(
  Schema.isMinLength(THREAD_SEARCH_QUERY_MIN),
  Schema.isMaxLength(THREAD_SEARCH_QUERY_MAX)
);

export const MessageSource = Schema.Literals(["user", "assistant", "notice"]);

export type MessageSource = typeof MessageSource.Type;

export const MessageHit = Schema.Struct({
  entryId: NonNegativeInt,
  offset: NonNegativeInt,
  source: MessageSource,
  snippet: Schema.String,
  matchingMessages: NonNegativeInt,
});

export type MessageHit = typeof MessageHit.Type;

export const ThreadSearchHit = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.OptionFromNullOr(Title),
  projectTitle: Schema.OptionFromNullOr(Title),
  titleMatch: Schema.Boolean,
  message: Schema.OptionFromNullOr(MessageHit),
});

export type ThreadSearchHit = typeof ThreadSearchHit.Type;

export const ThreadSearchResult = Schema.Struct({
  hits: Schema.Array(ThreadSearchHit),
  partial: Schema.Boolean,
});

export type ThreadSearchResult = typeof ThreadSearchResult.Type;

export interface ThreadSearchRequest {
  readonly query: string;
  readonly limit: number;
  readonly project: Option.Option<ProjectId>;
}

export interface SearchBounds {
  readonly threads: number;
  readonly entriesPerThread: number;
  readonly budget: Duration.Duration;
}

export const ThreadSearchBounds = Context.Reference<SearchBounds>(
  "cairn/server/rim/ThreadSearch/ThreadSearchBounds",
  {
    defaultValue: () => ({
      threads: 200,
      entriesPerThread: 5000,
      budget: Duration.seconds(2),
    }),
  }
);

export class ThreadSearchFailed extends Schema.TaggedError<ThreadSearchFailed>()(
  "ThreadSearchFailed",
  {
    message: Schema.String,
    reason: Schema.Literals(["views_unread"]),
    retryable: Schema.Boolean,
  }
) {}

type ThreadEntries = Effect.Success<
  ReturnType<PiHarness["Service"]["readEntries"]>
>;

interface Candidate {
  readonly threadId: ThreadId;
  readonly record: ThreadRecord;
  readonly projectTitle: Option.Option<Title>;
  readonly activeAt: DateTime.Utc;
}

const WHITESPACE = /\s+/gu;

const LOW_SURROGATE_MIN = 0xdc_00;

const LOW_SURROGATE_MAX = 0xdf_ff;

const splitsPair = (text: string, at: number): boolean => {
  const code = text.codePointAt(at) ?? 0;

  return code >= LOW_SURROGATE_MIN && code <= LOW_SURROGATE_MAX;
};

const cutAt = (text: string, at: number): number =>
  at > 0 && at < text.length && splitsPair(text, at) ? at - 1 : at;

const wordStartAfter = (text: string, from: number, limit: number): number => {
  const space = text.indexOf(" ", from);

  return space !== -1 && space < limit ? space + 1 : from;
};

export const snippetOf = (text: string, query: string): string => {
  const flat = text.replaceAll(WHITESPACE, " ").trim();
  const needle = needleOf(query).replaceAll(WHITESPACE, " ");
  const found = Math.max(0, flat.toLowerCase().indexOf(needle));
  const start =
    found <= SNIPPET_LEAD
      ? 0
      : cutAt(flat, wordStartAfter(flat, found - SNIPPET_LEAD, found));
  const end = cutAt(flat, Math.min(flat.length, start + SNIPPET_LENGTH));

  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
};

const activeAtOf = (record: ThreadRecord): DateTime.Utc => {
  let latest = record.requestedAt;

  for (const at of [record.run.startedAt, record.run.endedAt]) {
    if (Option.isSome(at)) {
      latest = DateTime.max(latest, at.value);
    }
  }

  return latest;
};

const newestFirst = Order.mapInput(
  Order.flip(DateTime.Order),
  (candidate: Candidate) => candidate.activeAt
);

const titleMatches = (candidate: Candidate, needle: string): boolean =>
  Option.exists(
    candidate.record.title,
    (title) => countOccurrences(title, needle) > 0
  );

const sourceOf = (role: string): MessageSource => {
  if (role === "user" || role === "assistant") {
    return role;
  }

  return "notice";
};

export const messageHitOf = (
  entries: ThreadEntries,
  query: string,
  entriesPerThread: number
): Option.Option<MessageHit> => {
  const needle = needleOf(query);
  const first = Math.max(0, entries.length - entriesPerThread);
  let newest = Option.none<Omit<MessageHit, "matchingMessages">>();
  let matchingMessages = 0;

  for (let offset = entries.length - 1; offset >= first; offset -= 1) {
    const entry = entries[offset];
    const item =
      entry === undefined ? Option.none() : projectEntry(entry, offset);
    const text = Option.flatMap(item, searchableTextOf);

    if (
      Option.isSome(item) &&
      Option.isSome(text) &&
      countOccurrences(text.value, needle) > 0
    ) {
      matchingMessages += 1;

      if (Option.isNone(newest)) {
        newest = Option.some({
          entryId: item.value.entryId,
          offset: item.value.offset,
          source: sourceOf(item.value.role),
          snippet: snippetOf(text.value, query),
        });
      }
    }
  }

  return Option.map(newest, (hit) => ({ ...hit, matchingMessages }));
};

interface RankedHit {
  readonly candidate: Candidate;
  readonly rank: number;
  readonly titleMatch: boolean;
  readonly message: Option.Option<MessageHit>;
}

const ranked = Order.combine(
  Order.mapInput(Order.flip(Order.Boolean), (hit: RankedHit) => hit.titleMatch),
  Order.mapInput(Order.Number, (hit: RankedHit) => hit.rank)
);

export class ThreadSearch extends Context.Service<
  ThreadSearch,
  {
    search(
      actor: Actor,
      request: ThreadSearchRequest
    ): Effect.Effect<ThreadSearchResult, ThreadSearchFailed>;
  }
>()("cairn/server/rim/ThreadSearch") {
  static readonly layer = Layer.effect(
    ThreadSearch,
    Effect.gen(function* () {
      const access = yield* DomainAccess;
      const pi = yield* PiHarness;

      const candidatesFor = (actor: Actor, onlyIn: Option.Option<ProjectId>) =>
        access
          .run(
            Effect.gen(function* () {
              const sidebarView = yield* ShellSidebarView;
              const earlierView = yield* EarlierThreadsView;
              const index = yield* ThreadIndexView;
              const sidebar = yield* sidebarView.get(BRAIN_KEY);
              const projects = Option.match(sidebar, {
                onNone: () => [],
                onSome: (shown) => shown.projects,
              });
              const earlier = yield* Effect.forEach(projects, (project) =>
                Effect.map(earlierView.get(project.projectId), (history) =>
                  Option.match(history, {
                    onNone: () => [],
                    onSome: (held) =>
                      held.topLevel.map((thread) => thread.threadId),
                  })
                )
              );
              const threadIds = new Set([
                ...Option.match(sidebar, {
                  onNone: () => [],
                  onSome: (shown) =>
                    shown.threads.map((thread) => thread.threadId),
                }),
                ...earlier.flat(),
              ]);
              const projectTitles = new Map(
                projects.map((project) => [project.projectId, project.title])
              );
              const states = yield* Effect.forEach(threadIds, (threadId) =>
                Effect.map(index.get(Thread.ref(threadId)), (state) =>
                  Option.flatMap(state, (found): Option.Option<Candidate> =>
                    found._tag === "Thread" &&
                    !found.deleted &&
                    mayCommandThreadFrom(actor, found.origin) &&
                    Option.match(onlyIn, {
                      onNone: () => true,
                      onSome: (projectId) => found.projectId === projectId,
                    })
                      ? Option.some({
                          threadId,
                          record: found,
                          projectTitle: Option.fromUndefinedOr(
                            projectTitles.get(found.projectId)
                          ),
                          activeAt: activeAtOf(found),
                        })
                      : Option.none()
                  )
                )
              );

              return states
                .flatMap((state) => Option.toArray(state))
                .toSorted(newestFirst);
            })
          )
          .pipe(
            Effect.catchTag("ConsistencyTimeout", () =>
              Effect.fail(
                new ThreadSearchFailed({
                  message:
                    "Thread search could not read the brain's thread lists in time. Nothing was searched; search again.",
                  reason: "views_unread",
                  retryable: true,
                })
              )
            )
          );

      const messagesOf = (candidate: Candidate, query: string, cap: number) =>
        pi.readEntries(candidate.threadId).pipe(
          Effect.map((entries) => messageHitOf(entries, query, cap)),
          Effect.map((hit) => ({ hit, read: true })),
          Effect.catchTags({
            ThreadNotOpen: () =>
              Effect.succeed({ hit: Option.none<MessageHit>(), read: true }),
            PiDurableError: (failure) =>
              Effect.logWarning("thread search could not read a thread").pipe(
                Effect.annotateLogs({
                  event: "thread-search-unread",
                  threadId: candidate.threadId,
                  cause: failure.message,
                }),
                Effect.as({ hit: Option.none<MessageHit>(), read: false })
              ),
          })
        );

      const search = Effect.fn("ThreadSearch.search")(function* (
        actor: Actor,
        request: ThreadSearchRequest
      ) {
        const bounds = yield* ThreadSearchBounds;
        const needle = needleOf(request.query);
        const candidates = yield* candidatesFor(actor, request.project);
        const startedAt = yield* Clock.currentTimeMillis;
        const deadline = startedAt + Duration.toMillis(bounds.budget);
        const scanned = new Map<ThreadId, Option.Option<MessageHit>>();
        let partial = candidates.length > bounds.threads;

        for (const candidate of candidates.slice(0, bounds.threads)) {
          if ((yield* Clock.currentTimeMillis) >= deadline) {
            partial = true;
            break;
          }

          const read = yield* messagesOf(
            candidate,
            request.query,
            bounds.entriesPerThread
          );

          partial ||= !read.read;
          scanned.set(candidate.threadId, read.hit);
        }

        const hits = candidates
          .map((candidate, rank): RankedHit => ({
            candidate,
            rank,
            titleMatch: titleMatches(candidate, needle),
            message: scanned.get(candidate.threadId) ?? Option.none(),
          }))
          .filter((hit) => hit.titleMatch || Option.isSome(hit.message))
          .toSorted(ranked)
          .slice(0, request.limit)
          .map(({ candidate, message, titleMatch }): ThreadSearchHit => ({
            threadId: candidate.threadId,
            projectId: candidate.record.projectId,
            title: candidate.record.title,
            projectTitle: candidate.projectTitle,
            titleMatch,
            message,
          }));

        return { hits, partial };
      });

      return ThreadSearch.of({ search });
    })
  );
}
