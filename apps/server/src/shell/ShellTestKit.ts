import { CommandId, ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { CairnRpcs, Viewer, ViewerMiddleware } from "@cairn/protocol/Rpc";
import { ProjectCreate } from "@cairn/protocol/ShellCommands";
import { Effect, Layer, Option } from "effect";

import { Database } from "../db/Database.ts";
import type { MigrationRecord } from "../db/Database.ts";
import { Shell0001 } from "../db/migrations/0001Shell.ts";
import { ReconciledEnds } from "./ReconciledEnds.ts";
import { projectIdFor, ThreadCreate } from "./ShellCommands.ts";
import { ShellStoreLayer } from "./ShellLayer.ts";

export const shellMigrations: MigrationRecord = { "0001_Shell": Shell0001 };

export const ShellTestLayer = ShellStoreLayer.pipe(
  Layer.provideMerge(ReconciledEnds.layer),
  Layer.provideMerge(Database.layerTest(shellMigrations))
);

const uuid7 = (variant: string, n: number) =>
  `0199f0c2-6a4e-7d4c-${variant}-${n.toString(16).padStart(12, "0")}`;

export const testCommandId = (n: number) => CommandId.make(uuid7("9a6b", n));

export const testThreadId = (n: number) => ThreadId.make(uuid7("8a6b", n));

export const createProject = (n: number, name = `project-${n}`) => {
  const commandId = testCommandId(1_000_000 + n);

  return {
    projectId: projectIdFor(commandId),
    command: ProjectCreate.make({
      commandId,
      workspaceRoot: `/srv/projects/${name}`,
      title: Option.none(),
    }),
  };
};

export const createThread = (projectId: ProjectId, n: number) =>
  ThreadCreate.make({
    commandId: testCommandId(2_000_000 + n),
    threadId: testThreadId(n),
    projectId,
    title: `Thread ${n}`,
    provider: "opencode-go",
    modelId: "small",
    thinkingLevel: "off",
    runtimeMode: "full-access",
    branch: Option.none(),
    worktreePath: Option.none(),
  });

export const unknownProjectId = ProjectId.make("prj_missing");

export const ShellRpcs = CairnRpcs.omit(
  "session.hello",
  "thread.launch",
  "thread.send",
  "thread.stop",
  "thread.withdraw",
  "thread.configure",
  "thread.respond",
  "thread.subscribe",
  "thread.history",
  "thread.entry",
  "projects.browse",
  "projects.ensureScratch",
  "projects.searchEntries",
  "git.branches",
  "attachments.createUploadUrl",
  "attachments.discard",
  "diff.turn",
  "diff.full",
  "models.list",
  "providers.status",
  "usage.subscribe",
  "skills.list",
  "skills.reload",
  "executor.status",
  "executor.signIn",
  "push.subscribe",
  "push.unsubscribe",
  "presence.report",
  "settings.get",
  "settings.update",
  "models.check",
  "spend.get",
  "budget.declare",
  "budget.get",
  "providers.login.start",
  "providers.login.cancel",
  "providers.logout",
  "goal.setCriteria",
  "goal.mark",
  "workflow.stop",
  "workflow.stopNode",
  "workflow.list",
  "workflow.eventStatus",
  "reach.list",
  "artifact.revoke",
  "portal.close",
  "portal.start"
);

export const ViewerTest = Layer.succeed(
  ViewerMiddleware,
  ViewerMiddleware.of((effect) =>
    Effect.provideService(effect, Viewer, { login: "owner@test" })
  )
);
