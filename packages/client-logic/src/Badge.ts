import type { ThreadId } from "@cairn/protocol/Ids";
import type { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { DateTime, Option } from "effect";

import { projectThreadOf } from "./ProjectThread.ts";

export const hasUnseenResult = (thread: ThreadShell): boolean =>
  Option.isNone(thread.activeRunId) &&
  Option.match(thread.latestRunCompletedAt, {
    onNone: () => false,
    onSome: (completed) =>
      Option.match(thread.lastVisitedAt, {
        onNone: () => true,
        onSome: (visited) => DateTime.isGreaterThan(completed, visited),
      }),
  });

export const hasPendingRequest = (thread: ThreadShell): boolean =>
  thread.pendingCount > 0 || Option.isSome(thread.pendingRuntimeRequest);

export const needsYou = (thread: ThreadShell): boolean =>
  hasPendingRequest(thread) ||
  (Option.isNone(thread.lineage) && hasUnseenResult(thread));

const rootOf = (thread: ThreadShell): ThreadId =>
  Option.match(thread.lineage, {
    onNone: () => thread.id,
    onSome: (lineage) => lineage.rootThreadId,
  });

export interface NeedsYouPage {
  readonly scratchThreadId: Option.Option<ThreadId>;
  readonly openThreadId: Option.Option<ThreadId>;
}

export const NO_PAGE: NeedsYouPage = {
  scratchThreadId: Option.none(),
  openThreadId: Option.none(),
};

const needsYouOn = (thread: ThreadShell, page: NeedsYouPage): boolean =>
  Option.contains(page.openThreadId, thread.id)
    ? hasPendingRequest(thread)
    : needsYou(thread);

export interface NeedsYouShell {
  readonly projects: ReadonlyArray<
    Pick<ProjectShell, "id" | "kind" | "projectThreadId">
  >;
  readonly threads: ReadonlyArray<ThreadShell>;
}

const reachableRoots = (
  shell: NeedsYouShell,
  scratchThreadId: Option.Option<ThreadId>
): ReadonlySet<ThreadId> => {
  const projectThreads = shell.projects
    .filter((project) => project.kind === "folder")
    .flatMap((project) =>
      Option.toArray(projectThreadOf(project, shell.threads))
    );

  const scratch = Option.toArray(
    Option.flatMap(scratchThreadId, (threadId) =>
      Option.fromUndefinedOr(
        shell.threads.find(
          (thread) => thread.id === threadId && Option.isNone(thread.lineage)
        )
      )
    )
  );

  return new Set(
    [...projectThreads, ...scratch].flatMap((thread) =>
      Option.isNone(thread.archivedAt) ? [thread.id] : []
    )
  );
};

export const rootsNeedingYou = (
  shell: NeedsYouShell,
  page: NeedsYouPage
): ReadonlySet<ThreadId> => {
  const reachable = reachableRoots(shell, page.scratchThreadId);
  const roots = new Set<ThreadId>();

  for (const thread of shell.threads) {
    const root = rootOf(thread);

    if (
      reachable.has(root) &&
      Option.isNone(thread.archivedAt) &&
      needsYouOn(thread, page)
    ) {
      roots.add(root);
    }
  }

  return roots;
};

export const needsYouCount = (
  shell: NeedsYouShell,
  page: NeedsYouPage
): number => rootsNeedingYou(shell, page).size;
