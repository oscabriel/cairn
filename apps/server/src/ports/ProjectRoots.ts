import { Project } from "@cairn/domain/aggregates/Project";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ProjectId } from "@cairn/domain/Ids";
import type { ConversationSpec } from "@cairn/domain/Ports";
import { workspaceFolderOf } from "@cairn/domain/Types";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { ConversationCwd } from "@cairn/harness/pi/PiHarness";
import { Context, Effect, Layer, Option, Stream } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export class ProjectRoots extends Context.Service<
  ProjectRoots,
  {
    recorded(projectId: ProjectId): Effect.Effect<Option.Option<string>>;
    lookup(projectId: ProjectId): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/ports/ProjectRoots") {
  static readonly layer = Layer.effect(
    ProjectRoots,
    Effect.gen(function* () {
      const access = yield* DomainAccess;
      const roots = new Map<ProjectId, string>();

      const absorb = (sidebar: ShellSidebar) =>
        Effect.sync(() => {
          for (const project of sidebar.projects) {
            roots.set(project.projectId, project.root);
          }
        });

      const lookup = (projectId: ProjectId) =>
        Option.match(Option.fromUndefinedOr(roots.get(projectId)), {
          onSome: (root) => Effect.succeedSome(root),
          onNone: () =>
            access
              .run(
                Effect.gen(function* () {
                  const view = yield* ShellSidebarView;

                  return yield* view.get(BRAIN_KEY);
                })
              )
              .pipe(
                Effect.tap(
                  Option.match({ onNone: () => Effect.void, onSome: absorb })
                ),
                Effect.map(() => Option.fromUndefinedOr(roots.get(projectId))),
                Effect.catchTag("ConsistencyTimeout", () =>
                  Effect.succeed(Option.none<string>())
                )
              ),
        });

      const recorded = (projectId: ProjectId) =>
        access.run(
          Effect.gen(function* () {
            const projects = yield* Project;
            const project = yield* projects.get(Project.ref(projectId));

            return project._tag === "Absent"
              ? Option.none<string>()
              : Option.some<string>(project.root);
          })
        );

      yield* access
        .run(
          Effect.gen(function* () {
            const view = yield* ShellSidebarView;

            yield* Stream.runForEach(
              view.watch(BRAIN_KEY),
              Option.match({ onNone: () => Effect.void, onSome: absorb })
            );
          })
        )
        .pipe(Effect.forkScoped);

      return ProjectRoots.of({
        recorded,
        lookup,
      });
    })
  );

  static readonly conversationCwd = Layer.effect(
    ConversationCwd,
    Effect.gen(function* () {
      const roots = yield* ProjectRoots;

      return Effect.fnUntraced(function* (spec: ConversationSpec) {
        return Option.isSome(spec.workspace.path)
          ? spec.workspace.path
          : workspaceFolderOf(
              spec.workspace,
              yield* roots.recorded(spec.projectId)
            );
      });
    })
  );
}
