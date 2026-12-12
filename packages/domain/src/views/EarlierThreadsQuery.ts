import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Order, Schema } from "effect";

import { Project } from "../aggregates/Project.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import { Thread } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ProjectId, ThreadId } from "../Ids.ts";
import { Title } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";
import { ThreadIndexView } from "./ThreadIndexView.ts";

export const TopLevelThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.OptionFromNullOr(Title),
  requestedAt: Schema.DateTimeUtc,
  archived: Schema.Boolean,
});

export type TopLevelThread = typeof TopLevelThread.Type;

export const ReplacedThread = Schema.Struct({
  threadId: ThreadId,
  replacedAt: Schema.DateTimeUtc,
});

export type ReplacedThread = typeof ReplacedThread.Type;

export const ProjectThreadHistory = Schema.Struct({
  topLevel: Schema.Array(TopLevelThread),
  replaced: Schema.Array(ReplacedThread),
});

export type ProjectThreadHistory = typeof ProjectThreadHistory.Type;

export const EarlierThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.OptionFromNullOr(Title),
  requestedAt: Schema.DateTimeUtc,
  replacedAt: Schema.DateTimeUtc,
});

export type EarlierThread = typeof EarlierThread.Type;

const newestFirst = Order.combine(
  Order.mapInput(
    Order.flip(DateTime.Order),
    (thread: EarlierThread) => thread.replacedAt
  ),
  Order.mapInput(Order.String, (thread: EarlierThread) => thread.threadId)
);

export const earlierThreads = (
  projectId: ProjectId,
  history: ProjectThreadHistory
): ReadonlyArray<EarlierThread> =>
  history.replaced
    .flatMap((replaced) =>
      history.topLevel
        .filter((thread) => thread.threadId === replaced.threadId)
        .map((thread) => ({
          threadId: thread.threadId,
          projectId,
          title: thread.title,
          requestedAt: thread.requestedAt,
          replacedAt: replaced.replacedAt,
        }))
    )
    .toSorted(newestFirst);

const topLevelProject = (state: ThreadState | null) =>
  state !== null && state._tag === "Thread" && Option.isNone(state.lineage)
    ? state.projectId
    : undefined;

export class EarlierThreadsView extends Domain.View(
  "EarlierThreadsView",
  {
    from: [Project, ThreadIndexView],
    key: ProjectId,
    state: ProjectThreadHistory,
    initial: { topLevel: [], replaced: [] },
    keyOf: {
      ProjectThreadBound: ({ source }) => source.id,
      ThreadIndexView: ({ state }) => topLevelProject(state),
    },
    evolve: {
      ProjectThreadBound: (history, event, { at }) =>
        Option.match(event.replaces, {
          onNone: () => history,
          onSome: (threadId) =>
            history.replaced.some((thread) => thread.threadId === threadId)
              ? history
              : {
                  ...history,
                  replaced: [...history.replaced, { threadId, replacedAt: at }],
                },
        }),
      ThreadIndexView: (history, event, { source, state }) => {
        if (state === null || state._tag !== "Thread") {
          return history;
        }

        return state.deleted
          ? {
              replaced: history.replaced.filter(
                (thread) => thread.threadId !== source.id
              ),
              topLevel: history.topLevel.filter(
                (thread) => thread.threadId !== source.id
              ),
            }
          : {
              replaced:
                event._tag === "ThreadUnarchived"
                  ? history.replaced.filter(
                      (thread) => thread.threadId !== source.id
                    )
                  : history.replaced,
              topLevel: replaceOrAppend(
                history.topLevel,
                (thread) => thread.threadId === source.id,
                {
                  threadId: source.id,
                  title: state.title,
                  requestedAt: state.requestedAt,
                  archived: state.archived,
                }
              ),
            };
      },
    },
  },
  {
    description:
      "Each project's top-level threads and the project threads a refresh replaced and nothing unarchived or deleted since, from which its earlier project threads are read.",
  }
) {}

export class EarlierThreadsQuery extends Domain.Query(
  "EarlierThreadsQuery",
  {
    input: { projectId: ProjectId },
    success: EarlierThread,
    paged: true,
    waitsFor: [EarlierThreadsView],
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
  },
  {
    description:
      "A project's earlier project threads, newest first, a page at a time: the sidebar's Previous (n) fold.",
  }
) {}

export class EarlierThreadQuery extends Domain.Query(
  "EarlierThreadQuery",
  {
    input: { threadId: ThreadId },
    success: Schema.OptionFromNullOr(EarlierThread),
    waitsFor: [EarlierThreadsView],
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
  },
  {
    description:
      "One earlier project thread by its id, or none when the thread is not one, for opening it read only from a link or a reload.",
  }
) {}

export const pageAfter = (
  threads: ReadonlyArray<EarlierThread>,
  page: Domain.Query.PageRequest
): Domain.Query.Page<EarlierThread> => {
  const start =
    page.after === undefined
      ? 0
      : threads.findIndex((thread) => thread.threadId === page.after) + 1;
  const entries =
    start === 0 && page.after !== undefined
      ? []
      : threads.slice(start, start + page.take);
  const last = entries.at(-1);

  return {
    entries,
    cursor:
      last !== undefined && start + entries.length < threads.length
        ? last.threadId
        : null,
  };
};

export const EarlierThreadsQueryLive = EarlierThreadsQuery.toLayer(
  Effect.gen(function* () {
    const histories = yield* EarlierThreadsView;

    return Effect.fn("EarlierThreadsQuery.handle")(function* (
      { projectId },
      page
    ) {
      yield* readBrainWide();

      const history = yield* histories.get(projectId).pipe(Effect.orDie);

      return pageAfter(
        Option.match(history, {
          onNone: () => [],
          onSome: (found) => earlierThreads(projectId, found),
        }),
        page
      );
    });
  })
);

export const EarlierThreadQueryLive = EarlierThreadQuery.toLayer(
  Effect.gen(function* () {
    const histories = yield* EarlierThreadsView;
    const threads = yield* ThreadIndexView;

    return Effect.fn("EarlierThreadQuery.handle")(function* ({ threadId }) {
      yield* readBrainWide();

      const thread = yield* threads
        .get(Thread.ref(threadId))
        .pipe(Effect.orDie);
      const projectId = Option.flatMap(thread, (state) =>
        state._tag === "Thread" ? Option.some(state.projectId) : Option.none()
      );

      if (Option.isNone(projectId)) {
        return Option.none();
      }

      const history = yield* histories.get(projectId.value).pipe(Effect.orDie);

      return Option.flatMap(history, (found) =>
        Option.fromUndefinedOr(
          earlierThreads(projectId.value, found).find(
            (earlier) => earlier.threadId === threadId
          )
        )
      );
    });
  })
);
