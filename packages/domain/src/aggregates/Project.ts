import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ProjectId, ThreadId } from "../Ids.ts";
import { Title, WorkspacePath } from "../Types.ts";

export const ActiveProject = Schema.TaggedStruct("Active", {
  title: Title,
  root: WorkspacePath,
  isScratch: Schema.Boolean,
  projectThreadId: Schema.OptionFromNullOr(ThreadId),
  addedAt: Schema.DateTimeUtc,
});

export type ActiveProject = typeof ActiveProject.Type;

export const ProjectState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  ActiveProject,
  Schema.TaggedStruct("Removed", {
    title: Title,
    root: WorkspacePath,
    isScratch: Schema.Boolean,
    removedAt: Schema.DateTimeUtc,
  }),
]);

export type ProjectState = typeof ProjectState.Type;

export class ProjectAdded extends Domain.Event("ProjectAdded", {
  title: Title,
  root: WorkspacePath,
  isScratch: Schema.Boolean,
}) {}

export class ProjectRenamed extends Domain.Event("ProjectRenamed", {
  title: Title,
}) {}

export class ProjectRemoved extends Domain.Event("ProjectRemoved", {}) {}

export class ProjectThreadBound extends Domain.Event("ProjectThreadBound", {
  threadId: ThreadId,
  replaces: Schema.OptionFromNullOr(ThreadId),
}) {}

export class ProjectThreadCleared extends Domain.Event("ProjectThreadCleared", {
  threadId: ThreadId,
}) {}

export class ProjectExists extends Domain.Rejection(
  "ProjectExists",
  { projectId: ProjectId },
  { httpApiStatus: 409 }
) {}

export class ProjectNotFound extends Domain.Rejection(
  "ProjectNotFound",
  { projectId: ProjectId },
  { httpApiStatus: 404 }
) {}

export class ProjectRemovedError extends Domain.Rejection(
  "ProjectRemovedError",
  { projectId: ProjectId },
  { httpApiStatus: 409 }
) {}

export const ProjectThreadConflictReason = Schema.Literals([
  "scratch_project",
  "replaces_mismatch",
  "project_thread_exists",
  "not_project_thread",
  "folder_project",
  "wrong_project",
  "current_project_thread",
]);

export class ProjectThreadConflict extends Domain.Rejection(
  "ProjectThreadConflict",
  {
    reason: ProjectThreadConflictReason,
    current: Schema.OptionFromNullOr(ThreadId),
  },
  { httpApiStatus: 409 }
) {}

export class AddProject extends Domain.Command("AddProject", {
  middleware: [AuthMiddleware],
  input: {
    projectId: ProjectId,
    title: Title,
    root: WorkspacePath,
    isScratch: Schema.Boolean,
  },
  events: [ProjectAdded],
  rejects: [ProjectExists, Forbidden],
}) {}

export class RenameProject extends Domain.Command("RenameProject", {
  middleware: [AuthMiddleware],
  input: { projectId: ProjectId, title: Title },
  events: [ProjectRenamed],
  rejects: [ProjectNotFound, ProjectRemovedError, Forbidden],
}) {}

export class RemoveProject extends Domain.Command("RemoveProject", {
  middleware: [AuthMiddleware],
  input: { projectId: ProjectId },
  events: [ProjectRemoved],
  rejects: [ProjectNotFound, Forbidden],
}) {}

export class BindProjectThread extends Domain.Command("BindProjectThread", {
  input: {
    projectId: ProjectId,
    threadId: ThreadId,
    replaces: Schema.OptionFromNullOr(ThreadId),
  },
  events: [ProjectThreadBound],
  rejects: [ProjectNotFound, ProjectRemovedError, ProjectThreadConflict],
}) {}

export class ClearProjectThread extends Domain.Command("ClearProjectThread", {
  input: { projectId: ProjectId, threadId: ThreadId },
  events: [ProjectThreadCleared],
  rejects: [ProjectNotFound, ProjectRemovedError],
}) {}

export const sameThread = (
  left: Option.Option<ThreadId>,
  right: Option.Option<ThreadId>
): boolean =>
  Option.isNone(left)
    ? Option.isNone(right)
    : Option.isSome(right) && left.value === right.value;

export const projectTitleOf = (state: ProjectState): Option.Option<Title> =>
  state._tag === "Absent" ? Option.none() : Option.some(state.title);

export const isScratchProject = (state: ProjectState): boolean =>
  state._tag !== "Absent" && state.isScratch;

export const activeProject = (
  state: ProjectState,
  projectId: ProjectId
): ActiveProject | ProjectNotFound | ProjectRemovedError => {
  if (state._tag === "Absent") {
    return new ProjectNotFound({ projectId });
  }

  return state._tag === "Removed"
    ? new ProjectRemovedError({ projectId })
    : state;
};

export const clearsProjectThread = (
  project: ActiveProject,
  threadId: ThreadId
): boolean =>
  Option.isSome(project.projectThreadId) &&
  project.projectThreadId.value === threadId;

export const projectThreadConflict = (
  project: ActiveProject,
  replaces: Option.Option<ThreadId>
): Option.Option<ProjectThreadConflict> => {
  if (project.isScratch) {
    return Option.some(
      new ProjectThreadConflict({
        reason: "scratch_project",
        current: project.projectThreadId,
      })
    );
  }

  return sameThread(project.projectThreadId, replaces)
    ? Option.none()
    : Option.some(
        new ProjectThreadConflict({
          reason: "replaces_mismatch",
          current: project.projectThreadId,
        })
      );
};

export class Project extends Domain.Aggregate(
  "Project",
  {
    id: ProjectId,
    state: ProjectState,
    initial: { _tag: "Absent" },
    invariants: {
      ScratchHoldsNoProjectThread: (project) =>
        project._tag !== "Active" ||
        !project.isScratch ||
        Option.isNone(project.projectThreadId),
    },
    commands: [
      AddProject,
      RenameProject,
      RemoveProject,
      BindProjectThread,
      ClearProjectThread,
    ],
    keyOf: (command) => command.projectId,
    decide: {
      AddProject: Effect.fn("Project.AddProject")(function* (project, command) {
        yield* commandBrainWide();

        return project._tag === "Active"
          ? yield* new ProjectExists({ projectId: command.projectId })
          : [
              new ProjectAdded({
                title: command.title,
                root: command.root,
                isScratch: command.isScratch,
              }),
            ];
      }),
      RenameProject: Effect.fn("Project.RenameProject")(
        function* (project, command) {
          yield* commandBrainWide();

          const active = activeProject(project, command.projectId);

          if (active._tag !== "Active") {
            return yield* active;
          }

          return active.title === command.title
            ? []
            : [new ProjectRenamed({ title: command.title })];
        }
      ),
      RemoveProject: Effect.fn("Project.RemoveProject")(
        function* (project, command) {
          yield* commandBrainWide();

          if (project._tag === "Absent") {
            return yield* new ProjectNotFound({ projectId: command.projectId });
          }

          return project._tag === "Removed" ? [] : [new ProjectRemoved({})];
        }
      ),
      BindProjectThread: (project, command) => {
        const active = activeProject(project, command.projectId);

        if (active._tag !== "Active") {
          return active;
        }

        if (
          Option.isSome(active.projectThreadId) &&
          active.projectThreadId.value === command.threadId
        ) {
          return [];
        }

        const conflict = projectThreadConflict(active, command.replaces);

        return Option.isSome(conflict)
          ? conflict.value
          : [
              new ProjectThreadBound({
                threadId: command.threadId,
                replaces: command.replaces,
              }),
            ];
      },
      ClearProjectThread: (project, command) => {
        const active = activeProject(project, command.projectId);

        if (active._tag !== "Active") {
          return active;
        }

        return clearsProjectThread(active, command.threadId)
          ? [new ProjectThreadCleared({ threadId: command.threadId })]
          : [];
      },
    },
    evolve: {
      ProjectAdded: (_, event, envelope) => ({
        _tag: "Active" as const,
        title: event.title,
        root: event.root,
        isScratch: event.isScratch,
        projectThreadId: Option.none(),
        addedAt: envelope.at,
      }),
      ProjectRenamed: (project, event) =>
        project._tag === "Active"
          ? { ...project, title: event.title }
          : project,
      ProjectRemoved: (project, _, envelope) =>
        project._tag === "Active"
          ? {
              _tag: "Removed" as const,
              title: project.title,
              root: project.root,
              isScratch: project.isScratch,
              removedAt: envelope.at,
            }
          : project,
      ProjectThreadBound: (project, event) =>
        project._tag === "Active" && !project.isScratch
          ? { ...project, projectThreadId: Option.some(event.threadId) }
          : project,
      ProjectThreadCleared: (project, event) =>
        project._tag === "Active" &&
        clearsProjectThread(project, event.threadId)
          ? { ...project, projectThreadId: Option.none() }
          : project,
    },
  },
  {
    description:
      "A folder or git repo on this brain's host, or the hidden scratch project, and its one project thread.",
  }
) {}
