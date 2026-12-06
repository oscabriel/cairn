import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { Array, DateTime, Option, Order } from "effect";

export type ManagedRow = Pick<
  ThreadShell,
  "id" | "projectId" | "lineage" | "createdAt"
>;

export const projectThreadOf = <T extends ManagedRow>(
  project: Pick<ProjectShell, "id" | "projectThreadId">,
  threads: ReadonlyArray<T>
): Option.Option<T> =>
  Option.flatMap(project.projectThreadId, (threadId) =>
    Option.fromUndefinedOr(
      threads.find(
        (thread) =>
          thread.id === threadId &&
          thread.projectId === project.id &&
          Option.isNone(thread.lineage)
      )
    )
  );

const newestFirst = Order.mapInput(
  Order.flip(DateTime.Order),
  (thread: ManagedRow) => thread.createdAt
);

export const managedThreadsOf = <T extends ManagedRow>(
  projectThreadId: ThreadId,
  threads: ReadonlyArray<T>
): ReadonlyArray<T> =>
  threads
    .filter((thread) =>
      Option.exists(
        thread.lineage,
        (lineage) => lineage.rootThreadId === projectThreadId
      )
    )
    .toSorted(newestFirst);

export const listedThreadsOf = <T extends ManagedRow>(
  project: Pick<ProjectShell, "id" | "projectThreadId">,
  threads: ReadonlyArray<T>
): ReadonlyArray<T> =>
  Option.match(projectThreadOf(project, threads), {
    onNone: () => [],
    onSome: (projectThread) => [
      projectThread,
      ...managedThreadsOf(projectThread.id, threads),
    ],
  });

const byRecentUpdate = Order.mapInput(
  Order.flip(DateTime.Order),
  (project: Pick<ProjectShell, "updatedAt">) => project.updatedAt
);

export const folderProjectsByRecent = <
  P extends Pick<ProjectShell, "kind" | "updatedAt">,
>(
  projects: ReadonlyArray<P>
): ReadonlyArray<P> =>
  projects
    .filter((project) => project.kind === "folder")
    .toSorted(byRecentUpdate);

export const defaultProjectOf = <
  P extends Pick<ProjectShell, "kind" | "updatedAt">,
>(
  projects: ReadonlyArray<P>
): Option.Option<P> => Array.head(folderProjectsByRecent(projects));

export const projectThreadToOpen = (
  project: Pick<ProjectShell, "kind" | "projectThreadId">
): Option.Option<ThreadId> =>
  project.kind === "folder" ? project.projectThreadId : Option.none();

export const newThreadOpens = (
  projects: ReadonlyArray<
    Pick<ProjectShell, "id" | "kind" | "updatedAt" | "projectThreadId">
  >,
  openProjectId: Option.Option<ProjectId>
): Option.Option<ThreadId> =>
  Option.flatMap(
    Option.orElse(
      Option.flatMap(openProjectId, (id) =>
        Array.findFirst(
          projects,
          (project) => project.id === id && project.kind === "folder"
        )
      ),
      () => defaultProjectOf(projects)
    ),
    projectThreadToOpen
  );
