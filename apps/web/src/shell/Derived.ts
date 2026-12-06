import { rootsNeedingYou } from "@cairn/client-logic/Badge";
import {
  defaultProjectOf,
  listedThreadsOf,
  managedThreadsOf,
  projectThreadOf,
} from "@cairn/client-logic/ProjectThread";
import {
  pendingSubagentRequests,
  subagentRequestFor,
} from "@cairn/client-logic/SubagentRollup";
import type { SubagentRequest } from "@cairn/client-logic/SubagentRollup";
import { STATE_LOOKS, threadState } from "@cairn/client-logic/ThreadState";
import type { ThreadCategory } from "@cairn/client-logic/ThreadState";
import { formatSidebarAge } from "@cairn/client-logic/Time";
import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { Array, DateTime, Option, Predicate } from "effect";

import type { Status } from "../ui/StatusChip.ts";
import { statusOfLabel } from "../ui/StatusChip.ts";
import type { Model } from "./Model.ts";

const NO_PROJECTS: ReadonlyArray<ProjectShell> = [];

const NO_THREADS: ReadonlyArray<ThreadShell> = [];

export const threadsOf = (model: Model): ReadonlyArray<ThreadShell> =>
  Option.match(model.context.shell, {
    onNone: () => NO_THREADS,
    onSome: (shell) => shell.threads,
  });

export const railProjectsOf = (model: Model): ReadonlyArray<ProjectShell> =>
  Option.match(model.context.shell, {
    onNone: () => NO_PROJECTS,
    onSome: (shell) =>
      shell.projects.filter((project) => project.kind === "folder"),
  });

export const folderOf = (
  input: string,
  home: Option.Option<string>
): string => {
  const trimmed = input.trim();

  const expanded = Option.match(home, {
    onNone: () => trimmed,
    onSome: (root) =>
      trimmed === "~" || trimmed.startsWith("~/")
        ? `${root}${trimmed.slice(1)}`
        : trimmed,
  });

  return expanded.length > 1 ? expanded.replace(/\/+$/u, "") : expanded;
};

export const projectAtFolder = (
  model: Model,
  folder: string
): Option.Option<ProjectShell> =>
  Array.findFirst(
    railProjectsOf(model),
    (project) => folderOf(project.workspaceRoot, Option.none()) === folder
  );

export const openThreadOf = (model: Model): Option.Option<ThreadShell> =>
  Predicate.isTagged(model.context.route, "Thread")
    ? Array.findFirst(
        threadsOf(model),
        (thread) =>
          Predicate.isTagged(model.context.route, "Thread") &&
          thread.id === model.context.route.params.threadId
      )
    : Option.none();

const openProjectId = (model: Model): Option.Option<ProjectId> =>
  Option.flatMap(openThreadOf(model), (thread) =>
    Option.map(
      Array.findFirst(
        railProjectsOf(model),
        (project) => project.id === thread.projectId
      ),
      (project) => project.id
    )
  );

export const openEarlierThreadOf = (
  model: Model
): Option.Option<ThreadShell> => {
  const { route } = model.context;

  if (
    !Predicate.isTagged(route, "Thread") ||
    Option.isSome(openThreadOf(model))
  ) {
    return Option.none();
  }

  const isRouted = (thread: ThreadShell) => thread.id === route.params.threadId;

  return Option.orElse(Option.filter(model.previous.opened, isRouted), () =>
    Option.flatMap(model.previous.rows, (rows) =>
      Array.findFirst(rows.threads, isRouted)
    )
  );
};

export const selectedProjectOf = (
  model: Model
): Option.Option<ProjectShell> => {
  const projects = railProjectsOf(model);
  const { route } = model.context;

  const byId = (id: ProjectId) =>
    Array.findFirst(projects, (project) => project.id === id);

  const onDraft =
    Predicate.isTagged(route, "Hero") || Predicate.isTagged(route, "Draft");

  return Option.firstSomeOf([
    onDraft
      ? Option.flatMap(model.context.draftProjectId, byId)
      : Option.none(),
    Option.flatMap(model.selectedProjectId, byId),
    Option.flatMap(openProjectId(model), byId),
    Option.flatMap(openEarlierThreadOf(model), (thread) =>
      byId(thread.projectId)
    ),
    defaultProjectOf(projects),
  ]);
};

export const previousKeyOf = (
  model: Model
): Option.Option<{ readonly key: string; readonly projectId: ProjectId }> =>
  Option.map(selectedProjectOf(model), (project) => ({
    key: `${project.id} ${Option.getOrElse(project.projectThreadId, () => "none")}`,
    projectId: project.id,
  }));

export const projectThreadFor = (
  model: Model,
  project: ProjectShell
): Option.Option<ThreadShell> => projectThreadOf(project, threadsOf(model));

export const managedThreadsFor = (
  model: Model,
  projectThread: ThreadShell
): ReadonlyArray<ThreadShell> =>
  managedThreadsOf(projectThread.id, threadsOf(model));

export interface RowStatus {
  readonly status: Status;
  readonly category: ThreadCategory;
}

const IDLE: Status = statusOfLabel(STATE_LOOKS.idle);

const DONE: Status = statusOfLabel(STATE_LOOKS.done);

export const rowStatusOf = (
  thread: ThreadShell,
  requests: ReadonlyMap<ThreadId, SubagentRequest>,
  nowMs: number
): RowStatus => {
  const state = threadState(thread, {
    now: DateTime.makeUnsafe(nowMs),
    subagentRequest: subagentRequestFor(requests, thread.id),
  });

  return {
    category: state.category,
    status: Option.match(state.label, {
      onSome: statusOfLabel,
      onNone: () => (Option.isSome(thread.latestRunCompletedAt) ? DONE : IDLE),
    }),
  };
};

export const requestsOf = (
  model: Model
): ReadonlyMap<ThreadId, SubagentRequest> =>
  pendingSubagentRequests(threadsOf(model));

export type ProjectMark = "needs" | "working" | "none";

export const projectMarkOf = (
  model: Model,
  project: ProjectShell,
  requests: ReadonlyMap<ThreadId, SubagentRequest>
): ProjectMark => {
  const threads = threadsOf(model);

  const page = {
    scratchThreadId: Option.none(),
    openThreadId: Option.map(openThreadOf(model), (thread) => thread.id),
  };

  if (rootsNeedingYou({ projects: [project], threads }, page).size > 0) {
    return "needs";
  }

  return listedThreadsOf(project, threads).some(
    (thread) => rowStatusOf(thread, requests, model.nowMs).category === "active"
  )
    ? "working"
    : "none";
};

export const projectLetterOf = (project: ProjectShell): string =>
  Option.getOrElse(
    Array.head(Array.fromIterable(project.title.trim())),
    () => "?"
  ).toUpperCase();

export const managedAgeOf = (thread: ThreadShell, nowMs: number): string =>
  formatSidebarAge(
    Option.getOrElse(
      Option.orElse(
        thread.latestRunStartedAt,
        () => thread.latestRunCompletedAt
      ),
      () => thread.createdAt
    ),
    nowMs
  );

export const managedMetaOf = (
  thread: ThreadShell,
  row: RowStatus,
  nowMs: number
): string => `${row.status.word} · ${managedAgeOf(thread, nowMs)}`;

export const projectThreadAgeOf = (
  thread: ThreadShell,
  nowMs: number
): string =>
  formatSidebarAge(
    Option.getOrElse(thread.latestRunStartedAt, () => thread.createdAt),
    nowMs
  );

export type ThreadRole = "project-thread" | "managed" | "scratch" | "thread";

export const threadRoleOf = (model: Model, thread: ThreadShell): ThreadRole => {
  const project = Option.flatMap(model.context.shell, (shell) =>
    Array.findFirst(shell.projects, (each) => each.id === thread.projectId)
  );

  if (Option.exists(project, (found) => found.kind === "scratch")) {
    return "scratch";
  }

  if (Option.isSome(thread.lineage)) {
    return "managed";
  }

  return Option.exists(project, (found) =>
    Option.contains(found.projectThreadId, thread.id)
  )
    ? "project-thread"
    : "thread";
};

export const projectOfThread = (
  model: Model,
  thread: ThreadShell
): Option.Option<ProjectShell> =>
  Option.flatMap(model.context.shell, (shell) =>
    Array.findFirst(shell.projects, (each) => each.id === thread.projectId)
  );
