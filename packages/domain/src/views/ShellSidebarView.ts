import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Order, Schema } from "effect";

import { Project } from "../aggregates/Project.ts";
import { RunState } from "../aggregates/Thread.ts";
import { hasUnseenResult, ThreadVisit } from "../aggregates/ThreadVisit.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  ApprovalId,
  BRAIN_KEY,
  BrainSingletonKey,
  ProjectId,
  ThreadId,
} from "../Ids.ts";
import {
  ApprovalKind,
  BranchName,
  HandPath,
  ModelSpec,
  NonNegativeInt,
  RelationToParent,
  Spent,
  ThreadLineage,
  Title,
  WorkspacePath,
} from "../Types.ts";
import type { RunActivity, Workspace } from "../Types.ts";
import { ApprovalIndexView } from "./ApprovalIndexView.ts";
import { GoalPanelView, GoalTally } from "./GoalPanelView.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";
import { ThreadIndexView } from "./ThreadIndexView.ts";

export const SidebarProject = Schema.Struct({
  projectId: ProjectId,
  title: Title,
  root: WorkspacePath,
  isScratch: Schema.Boolean,
  projectThreadId: Schema.OptionFromNullOr(ThreadId),
  earlierThreadIds: Schema.Array(ThreadId),
});

export type SidebarProject = typeof SidebarProject.Type;

export const SidebarThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  lineage: Schema.OptionFromNullOr(ThreadLineage),
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromOptionalKey(ModelSpec),
  run: RunState,
  requestedAt: Schema.DateTimeUtc,
  branch: Schema.OptionFromNullOr(BranchName),
  folder: Schema.optionalKey(HandPath),
  spent: Spent,
});

export type SidebarThread = typeof SidebarThread.Type;

export const SidebarVisit = Schema.Struct({
  threadId: ThreadId,
  lastVisitedAt: Schema.DateTimeUtc,
});

export type SidebarVisit = typeof SidebarVisit.Type;

export const SidebarRequest = Schema.Struct({
  approvalId: ApprovalId,
  threadId: ThreadId,
  rootThreadId: ThreadId,
  kind: ApprovalKind,
});

export type SidebarRequest = typeof SidebarRequest.Type;

export const SidebarGoal = Schema.Struct({
  threadId: ThreadId,
  tally: GoalTally,
});

export type SidebarGoal = typeof SidebarGoal.Type;

export const ThreadRow = Schema.Struct({
  threadId: ThreadId,
  title: Schema.OptionFromNullOr(Title),
  model: Schema.OptionFromOptionalKey(ModelSpec),
  relation: Schema.OptionFromNullOr(RelationToParent),
  run: RunState,
  lastActivityAt: Schema.DateTimeUtc,
  branch: Schema.OptionFromNullOr(BranchName),
  folder: Schema.optionalKey(HandPath),
  spent: Spent,
  resting: Schema.Boolean,
  pendingRequests: NonNegativeInt,
  requestKinds: Schema.Array(ApprovalKind),
  liveChildren: NonNegativeInt,
  unseen: Schema.Boolean,
  goal: Schema.OptionFromNullOr(GoalTally),
});

export type ThreadRow = typeof ThreadRow.Type;

export const ProjectRow = Schema.Struct({
  projectId: ProjectId,
  title: Title,
  isScratch: Schema.Boolean,
  projectThread: Schema.OptionFromNullOr(ThreadRow),
  managed: Schema.Array(ThreadRow),
  topLevel: Schema.Array(ThreadRow),
  liveCount: NonNegativeInt,
  restingCount: NonNegativeInt,
  earlierCount: NonNegativeInt,
  pendingRequests: NonNegativeInt,
  needsYou: Schema.Boolean,
});

export type ProjectRow = typeof ProjectRow.Type;

export const SidebarFacts = Schema.Struct({
  projects: Schema.Array(SidebarProject),
  threads: Schema.Array(SidebarThread),
  requests: Schema.Array(SidebarRequest),
  goals: Schema.Array(SidebarGoal),
  visits: Schema.Array(SidebarVisit),
});

export type SidebarFacts = typeof SidebarFacts.Type;

export const ShellSidebar = Schema.Struct({
  ...SidebarFacts.fields,
  rows: Schema.Array(ProjectRow),
  needsYouCount: NonNegativeInt,
});

export type ShellSidebar = typeof ShellSidebar.Type;

export const isLiveActivity = (activity: RunActivity): boolean =>
  activity === "preparing" || activity === "working";

const newestFirst = Order.mapInput(
  Order.flip(DateTime.Order),
  (thread: SidebarThread) => thread.requestedAt
);

export const lastVisitOf = (
  facts: SidebarFacts,
  threadId: ThreadId
): Option.Option<DateTime.Utc> =>
  Option.map(
    Option.fromUndefinedOr(
      facts.visits.find((visit) => visit.threadId === threadId)
    ),
    (visit) => visit.lastVisitedAt
  );

export const lastActivityOf = (thread: SidebarThread): DateTime.Utc =>
  Option.getOrElse(
    Option.orElse(thread.run.endedAt, () => thread.run.startedAt),
    () => thread.requestedAt
  );

export const branchOfWorkspace = (
  workspace: Workspace
): Option.Option<typeof BranchName.Type> =>
  workspace._tag === "ScratchDir" || workspace._tag === "HandFolder"
    ? Option.none()
    : workspace.branch;

const folderOnHand = (workspace: Workspace): Pick<SidebarThread, "folder"> =>
  workspace._tag === "HandFolder" ? { folder: workspace.folder } : {};

const requestKindsOf = (
  requests: ReadonlyArray<SidebarRequest>
): ReadonlyArray<ApprovalKind> => [
  ...new Set(requests.map((request) => request.kind)),
];

const liveChildrenOf = (facts: SidebarFacts, threadId: ThreadId): number =>
  facts.threads.filter(
    (thread) =>
      Option.exists(
        thread.lineage,
        (lineage) => lineage.parentThreadId === threadId
      ) && isLiveActivity(thread.run.activity)
  ).length;

const threadRow = (facts: SidebarFacts, thread: SidebarThread): ThreadRow => {
  const requests = facts.requests.filter(
    (request) => request.threadId === thread.threadId
  );
  const pendingRequests = requests.length;

  return {
    threadId: thread.threadId,
    title: thread.title,
    model: thread.model,
    relation: Option.map(thread.lineage, (lineage) => lineage.relation),
    run: thread.run,
    lastActivityAt: lastActivityOf(thread),
    branch: thread.branch,
    ...(thread.folder === undefined ? {} : { folder: thread.folder }),
    spent: thread.spent,
    resting: pendingRequests === 0 && !isLiveActivity(thread.run.activity),
    pendingRequests,
    requestKinds: requestKindsOf(requests),
    liveChildren: liveChildrenOf(facts, thread.threadId),
    unseen: hasUnseenResult(thread, lastVisitOf(facts, thread.threadId)),
    goal: Option.map(
      Option.fromUndefinedOr(
        facts.goals.find((goal) => goal.threadId === thread.threadId)
      ),
      (goal) => goal.tally
    ),
  };
};

const treeRequests = (facts: SidebarFacts, rootThreadId: ThreadId): number =>
  facts.requests.filter(
    (request) =>
      request.rootThreadId === rootThreadId || request.threadId === rootThreadId
  ).length;

const projectRow = (
  facts: SidebarFacts,
  project: SidebarProject
): ProjectRow => {
  const { projectThreadId } = project;
  const projectThread = Option.flatMap(projectThreadId, (threadId) =>
    Option.fromUndefinedOr(
      facts.threads.find((thread) => thread.threadId === threadId)
    )
  );
  const managed = Option.match(projectThreadId, {
    onNone: () => [],
    onSome: (rootThreadId) =>
      facts.threads.filter((thread) =>
        Option.exists(
          thread.lineage,
          (lineage) => lineage.rootThreadId === rootThreadId
        )
      ),
  })
    .toSorted(newestFirst)
    .map((thread) => threadRow(facts, thread));
  const topLevel = facts.threads
    .filter(
      (thread) =>
        thread.projectId === project.projectId &&
        Option.isNone(thread.lineage) &&
        !Option.exists(projectThreadId, (id) => id === thread.threadId)
    )
    .toSorted(newestFirst)
    .map((thread) => threadRow(facts, thread));
  const pendingRequests = Option.match(projectThreadId, {
    onNone: () => 0,
    onSome: (rootThreadId) => treeRequests(facts, rootThreadId),
  });
  const projectThreadRow = Option.map(projectThread, (thread) =>
    threadRow(facts, thread)
  );

  return {
    projectId: project.projectId,
    title: project.title,
    isScratch: project.isScratch,
    projectThread: projectThreadRow,
    managed,
    topLevel,
    liveCount: managed.filter((row) => !row.resting).length,
    restingCount: managed.filter((row) => row.resting).length,
    earlierCount: project.earlierThreadIds.length,
    pendingRequests,
    needsYou: project.isScratch
      ? topLevel[0]?.unseen === true
      : Option.exists(
          projectThreadRow,
          (row) => pendingRequests > 0 || row.unseen
        ),
  };
};

export const shellSidebarOf = (facts: SidebarFacts): ShellSidebar => {
  const rows = facts.projects.map((project) => projectRow(facts, project));

  return {
    ...facts,
    rows,
    needsYouCount: rows.filter((row) => row.needsYou).length,
  };
};

const withVisit = (
  sidebar: ShellSidebar,
  threadId: ThreadId,
  lastVisitedAt: DateTime.Utc
): ShellSidebar =>
  shellSidebarOf({
    ...sidebar,
    visits: replaceOrAppend(
      sidebar.visits,
      (visit) => visit.threadId === threadId,
      { threadId, lastVisitedAt }
    ),
  });

const withProject = (
  sidebar: ShellSidebar,
  projectId: ProjectId,
  change: (project: SidebarProject) => SidebarProject
): ShellSidebar =>
  shellSidebarOf({
    ...sidebar,
    projects: sidebar.projects.map((project) =>
      project.projectId === projectId ? change(project) : project
    ),
  });

export class ShellSidebarView extends Domain.View(
  "ShellSidebarView",
  {
    from: [
      Project,
      ThreadIndexView,
      ApprovalIndexView,
      GoalPanelView,
      ThreadVisit,
    ],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: ShellSidebar,
    initial: shellSidebarOf({
      projects: [],
      threads: [],
      requests: [],
      goals: [],
      visits: [],
    }),
    keyOf: {
      Project: () => BRAIN_KEY,
      ThreadIndexView: () => BRAIN_KEY,
      ApprovalIndexView: () => BRAIN_KEY,
      GoalPanelView: () => BRAIN_KEY,
      ThreadVisit: () => BRAIN_KEY,
    },
    version: 4,
    evolve: {
      ProjectAdded: (sidebar, event, { source }) =>
        shellSidebarOf({
          ...sidebar,
          projects: replaceOrAppend(
            sidebar.projects,
            (project) => project.projectId === source.id,
            {
              projectId: source.id,
              title: event.title,
              root: event.root,
              isScratch: event.isScratch,
              projectThreadId: Option.none(),
              earlierThreadIds: [],
            }
          ),
        }),
      ProjectRenamed: (sidebar, event, { source }) =>
        withProject(sidebar, source.id, (project) => ({
          ...project,
          title: event.title,
        })),
      ProjectRemoved: (sidebar, _event, { source }) =>
        shellSidebarOf({
          ...sidebar,
          projects: sidebar.projects.filter(
            (project) => project.projectId !== source.id
          ),
        }),
      ProjectThreadBound: (sidebar, event, { source }) =>
        withProject(sidebar, source.id, (project) => ({
          ...project,
          projectThreadId: Option.some(event.threadId),
          earlierThreadIds: Option.match(event.replaces, {
            onNone: () => project.earlierThreadIds,
            onSome: (replaced) =>
              project.earlierThreadIds.includes(replaced)
                ? project.earlierThreadIds
                : [...project.earlierThreadIds, replaced],
          }),
        })),
      ProjectThreadCleared: (sidebar, event, { source }) =>
        withProject(sidebar, source.id, (project) => ({
          ...project,
          projectThreadId: Option.filter(
            project.projectThreadId,
            (threadId) => threadId !== event.threadId
          ),
        })),
      ThreadIndexView: (sidebar, event, { source, state }) => {
        if (state === null || state._tag !== "Thread") {
          return sidebar;
        }

        const others = sidebar.threads.filter(
          (thread) => thread.threadId !== source.id
        );
        return shellSidebarOf({
          ...sidebar,
          projects:
            event._tag === "ThreadUnarchived" || state.deleted
              ? sidebar.projects.map((project) => ({
                  ...project,
                  earlierThreadIds: project.earlierThreadIds.filter(
                    (threadId) => threadId !== source.id
                  ),
                }))
              : sidebar.projects,
          threads:
            state.archived || state.deleted
              ? others
              : replaceOrAppend(
                  sidebar.threads,
                  (thread) => thread.threadId === source.id,
                  {
                    threadId: source.id,
                    projectId: state.projectId,
                    lineage: state.lineage,
                    title: state.title,
                    model: state.model,
                    run: state.run,
                    requestedAt: state.requestedAt,
                    branch: branchOfWorkspace(state.workspace),
                    ...folderOnHand(state.workspace),
                    spent: state.spent,
                  }
                ),
        });
      },
      ApprovalIndexView: (sidebar, _event, { source, state }) => {
        if (state === null || state._tag !== "Requested") {
          return sidebar;
        }

        const others = sidebar.requests.filter(
          (request) => request.approvalId !== source.id
        );
        const asksUser = state.status === "pending" && state.route === "user";

        return shellSidebarOf({
          ...sidebar,
          requests: asksUser
            ? replaceOrAppend(
                sidebar.requests,
                (request) => request.approvalId === source.id,
                {
                  approvalId: source.id,
                  threadId: state.threadId,
                  rootThreadId: state.rootThreadId,
                  kind: state.kind,
                }
              )
            : others,
        });
      },
      ThreadVisited: (sidebar, event, { source }) =>
        withVisit(sidebar, source.id, event.at),
      ThreadMarkedUnread: (sidebar, event, { source }) =>
        withVisit(sidebar, source.id, event.visitedAt),
      GoalPanelView: (sidebar, _event, { source, state }) => {
        if (state === null || state.goal._tag !== "Bound") {
          return sidebar;
        }

        return state.status === "cleared"
          ? shellSidebarOf({
              ...sidebar,
              goals: sidebar.goals.filter(
                (goal) => goal.threadId !== source.id
              ),
            })
          : shellSidebarOf({
              ...sidebar,
              goals: replaceOrAppend(
                sidebar.goals,
                (goal) => goal.threadId === source.id,
                { threadId: source.id, tally: state.tally }
              ),
            });
      },
    },
  },
  {
    description:
      "This brain's shell sidebar: each project with its project thread, the threads it manages (live and resting), its earlier project threads count, the requests waiting in its tree, each thread's unseen result, goal tally, last activity, branch and spend, and the Needs you count across the brain.",
  }
) {}

export const ShellSidebarViewLive = ShellSidebarView.toLayer(
  Effect.succeed(() => readBrainWide())
);
