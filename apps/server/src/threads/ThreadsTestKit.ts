import path from "node:path";

import { RequestId, ThreadId } from "@cairn/protocol/Ids";
import type { CommandId, ProjectId } from "@cairn/protocol/Ids";
import type {
  ThreadLaunchInput,
  WorkspaceStrategy,
} from "@cairn/protocol/Launch";
import { ProjectCreate } from "@cairn/protocol/ShellCommands";
import { NodeServices } from "@effect/platform-node";
import { Clock, Context, Effect, Latch, Layer, Option, Ref } from "effect";
import type { FileSystem } from "effect";
import type { SqlClient } from "effect/sql";

import { AttachmentsLayer } from "../attachments/AttachmentsLayer.ts";
import type { AttachmentStore } from "../attachments/AttachmentStore.ts";
import type { HarnessSeam } from "../brain/HarnessSeam.ts";
import {
  scriptedAnswer,
  ScriptedHarness,
  ScriptedModel,
  ScriptedStore,
  ScriptedTools,
} from "../brain/ScriptedHarness.ts";
import { ServerConfig } from "../Config.ts";
import { Database } from "../db/Database.ts";
import { Shell0001 } from "../db/migrations/0001Shell.ts";
import { Launches0002 } from "../db/migrations/0002Launches.ts";
import { Attachments0003 } from "../db/migrations/0003Attachments.ts";
import { Git } from "../git/Git.ts";
import { FileSearch } from "../projects/FileSearch.ts";
import { Projects } from "../projects/Projects.ts";
import { ScratchProject } from "../projects/ScratchProject.ts";
import { Worktrees } from "../projects/Worktrees.ts";
import { CommandReceipts } from "../shell/CommandReceipts.ts";
import { EventSink } from "../shell/EventSink.ts";
import { EventStore } from "../shell/EventStore.ts";
import { projectIdFor } from "../shell/ShellCommands.ts";
import { ShellStoreLayer } from "../shell/ShellLayer.ts";
import { ShellSnapshot } from "../shell/ShellSnapshot.ts";
import { ShellStream } from "../shell/ShellStream.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { BranchNames } from "./BranchNames.ts";
import { LaunchStore } from "./LaunchStore.ts";
import { StopHooks } from "./StopHooks.ts";
import { ThreadLaunch } from "./ThreadLaunch.ts";
import { Threads } from "./Threads.ts";
import { ThreadTitles } from "./ThreadTitles.ts";
import { TitleModel } from "./TitleModel.ts";
import type { TurnContent } from "./TurnContent.ts";
import { TurnContentLive } from "./TurnContentStages.ts";

export const COMMIT_OPTIONS: ReadonlyArray<string> = [
  "-c",
  "user.name=Cairn Test",
  "-c",
  "user.email=test@localhost",
  "-c",
  "commit.gpgsign=false",
];

export class TitleScript extends Context.Service<
  TitleScript,
  {
    readonly prompts: Ref.Ref<ReadonlyArray<string>>;
    readonly branch: Ref.Ref<Option.Option<string>>;
    readonly title: Ref.Ref<Option.Option<string>>;
    readonly gate: Latch.Latch;
  }
>()("cairn/server/threads/ThreadsTestKit/TitleScript") {}

export const TitleModelScripted = (options: { readonly held: boolean }) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
      const branch = yield* Ref.make(Option.none<string>());
      const title = yield* Ref.make(Option.none<string>());
      const gate = yield* Latch.make(!options.held);

      const model = TitleModel.of({
        complete: (prompt) =>
          Effect.gen(function* () {
            yield* Ref.update(prompts, (all) => [...all, prompt]);
            yield* gate.await;

            return yield* Ref.get(
              prompt.includes("git branch names") ? branch : title
            );
          }),
      });

      return Context.make(TitleModel, model).pipe(
        Context.add(
          TitleScript,
          TitleScript.of({ prompts, branch, title, gate })
        )
      );
    })
  );

export class ModelGate extends Context.Service<
  ModelGate,
  { readonly open: Effect.Effect<void> }
>()("cairn/server/threads/ThreadsTestKit/ModelGate") {}

export const HeldModel = Layer.effectContext(
  Effect.gen(function* () {
    const gate = yield* Latch.make(false);

    const model = ScriptedModel.of({
      answer: () =>
        Effect.gen(function* () {
          yield* gate.await;

          return scriptedAnswer("done", yield* Clock.currentTimeMillis);
        }),
    });

    return Context.make(ScriptedModel, model).pipe(
      Context.add(
        ModelGate,
        ModelGate.of({
          open: gate.open.pipe(Effect.asVoid),
        })
      )
    );
  })
);

export const heldWorktrees = (gate: Latch.Latch) =>
  Layer.effect(
    Worktrees,
    Effect.gen(function* () {
      const real = yield* Worktrees;

      return Worktrees.of({
        ...real,
        create: (input) => Effect.andThen(gate.await, real.create(input)),
      });
    })
  ).pipe(Layer.provide(Worktrees.layerNoDeps));

export const heldLaunchInserts = (
  inserted: Latch.Latch,
  release: Latch.Latch
) =>
  Layer.effect(
    LaunchStore,
    Effect.gen(function* () {
      const real = yield* LaunchStore;

      return LaunchStore.of({
        ...real,
        insert: (input, from) =>
          real.insert(input, from).pipe(
            Effect.tap(() => inserted.open),
            Effect.tap(() => release.await)
          ),
      });
    })
  ).pipe(Layer.provide(LaunchStore.layerNoDeps));

export const heldEnsuredUpdates = (
  reached: Latch.Latch,
  release: Latch.Latch
) =>
  Layer.effect(
    LaunchStore,
    Effect.gen(function* () {
      const real = yield* LaunchStore;

      return LaunchStore.of({
        ...real,
        update: (row) =>
          row.phase === "ensured"
            ? reached.open.pipe(
                Effect.andThen(release.await),
                Effect.andThen(real.update(row))
              )
            : real.update(row),
      });
    })
  ).pipe(Layer.provide(LaunchStore.layerNoDeps));

export const threadMigrations = {
  "0001_Shell": Shell0001,
  "0002_Launches": Launches0002,
  "0003_Attachments": Attachments0003,
};

const testShell = ShellStoreLayer.pipe(
  Layer.provideMerge(Database.layerTest(threadMigrations))
);

export const fileShell = (
  filename: string,
  rows: Layer.Layer<
    ThreadRows,
    never,
    SqlClient.SqlClient
  > = ThreadRows.layerNoDeps
) =>
  ShellStream.layerNoDeps.pipe(
    Layer.provideMerge(ShellSnapshot.layerNoDeps),
    Layer.provideMerge(
      EventSink.layerNoDeps.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            EventStore.layerNoDeps,
            CommandReceipts.layerNoDeps,
            Projects.layerNoDeps,
            rows
          )
        )
      )
    ),
    Layer.provideMerge(
      Database.layer({ filename, migrations: threadMigrations })
    )
  );

export const threadsTestLayer = <T, E1, R1, M, E2, R2>(options: {
  readonly dataDir: string;
  readonly titleModel: Layer.Layer<T, E1, R1>;
  readonly model: Layer.Layer<M, E2, R2>;
  readonly turnContent?: Layer.Layer<TurnContent, never, AttachmentStore>;
  readonly stopHooks?: Layer.Layer<StopHooks>;
  readonly worktrees?: Layer.Layer<
    Worktrees,
    never,
    Git | FileSystem.FileSystem
  >;
  readonly launchStore?: Layer.Layer<LaunchStore, never, SqlClient.SqlClient>;
  readonly harness?: Layer.Layer<HarnessSeam>;
  readonly shell?: Layer.Layer<
    Layer.Success<typeof testShell>,
    Layer.Error<typeof testShell>
  >;
}) => {
  const shell = options.shell ?? testShell;

  const scripted = ScriptedHarness.layerNoDeps.pipe(
    Layer.provideMerge(ScriptedStore.layer),
    Layer.provideMerge(ScriptedTools.layerEcho),
    Layer.provideMerge(options.model)
  );

  const harness =
    options.harness === undefined
      ? scripted
      : Layer.merge(scripted, options.harness);

  const projects = Layer.mergeAll(
    ScratchProject.layerNoDeps,
    FileSearch.layerNoDeps
  ).pipe(
    Layer.provideMerge(options.worktrees ?? Worktrees.layerNoDeps),
    Layer.provideMerge(Git.layerNoDeps)
  );

  const naming = Layer.mergeAll(
    ThreadTitles.layerNoDeps,
    BranchNames.layerNoDeps
  ).pipe(Layer.provideMerge(options.titleModel));

  return Threads.layerNoDeps.pipe(
    Layer.provideMerge(ThreadLaunch.layerNoDeps),
    Layer.provideMerge(
      Layer.mergeAll(
        options.launchStore ?? LaunchStore.layerNoDeps,
        options.turnContent ?? TurnContentLive,
        options.stopHooks ?? StopHooks.layerNone,
        naming,
        projects,
        harness
      )
    ),
    Layer.provideMerge(AttachmentsLayer),
    Layer.provideMerge(shell),
    Layer.provideMerge(ServerConfig.layerWith({ dataDir: options.dataDir })),
    Layer.provideMerge(NodeServices.layer)
  );
};

export const makeRepository = Effect.fn("ThreadsTestKit.makeRepository")(
  function* (dir: string) {
    const git = yield* Git;

    yield* git.stdout("test", path.dirname(dir), [
      "init",
      "--quiet",
      "-b",
      "main",
      dir,
    ]);
    yield* git.stdout("test", dir, [
      ...COMMIT_OPTIONS,
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "init",
    ]);
  }
);

export const addProject = Effect.fn("ThreadsTestKit.addProject")(function* (
  workspaceRoot: string
) {
  const sink = yield* EventSink;
  const commandId = yield* sink.mintCommandId;

  yield* sink.commitCommand(
    ProjectCreate.make({ commandId, workspaceRoot, title: Option.none() })
  );

  return projectIdFor(commandId);
});

export const launchInput = Effect.fn("ThreadsTestKit.launchInput")(function* (
  projectId: ProjectId,
  workspace: WorkspaceStrategy,
  text: string
) {
  const sink = yield* EventSink;
  const commandId: CommandId = yield* sink.mintCommandId;
  const threadId = ThreadId.make(yield* sink.mintCommandId);

  const input: ThreadLaunchInput = {
    commandId,
    threadId,
    projectId,
    title: Option.none(),
    model: { provider: "scripted", modelId: "scripted" },
    thinkingLevel: "off",
    runtimeMode: "full-access",
    workspace,
    initialMessage: {
      requestId: RequestId.make(`launch-${threadId}`),
      text,
      attachments: [],
      skillRefs: [],
    },
  };

  return input;
});
