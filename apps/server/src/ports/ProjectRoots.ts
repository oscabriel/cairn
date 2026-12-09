import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ProjectId } from "@cairn/domain/Ids";
import type { ConversationSpec } from "@cairn/domain/Ports";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { ConversationCwd, workspaceCwd } from "@cairn/harness/pi/PiHarness";
import { Context, Effect, Layer, Option, Stream } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export class ProjectRoots extends Context.Service<
  ProjectRoots,
  {
    rootOf(projectId: ProjectId): Option.Option<string>;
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
        rootOf: (projectId) => Option.fromUndefinedOr(roots.get(projectId)),
        lookup,
      });
    })
  );

  static readonly conversationCwd = Layer.effect(
    ConversationCwd,
    Effect.gen(function* () {
      const roots = yield* ProjectRoots;

      return (spec: ConversationSpec): Option.Option<string> =>
        spec.workspace._tag === "ProjectCheckout"
          ? Option.orElse(workspaceCwd(spec), () =>
              roots.rootOf(spec.projectId)
            )
          : workspaceCwd(spec);
    })
  );
}
