import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer } from "effect";

import { AttachmentsLayer } from "./attachments/AttachmentsLayer.ts";
import { BootLayer } from "./Boot.ts";
import { runBootRepairs } from "./BootRepairs.ts";
import { Brain } from "./brain/Brain.ts";
import { BrainConfig } from "./brain/BrainConfig.ts";
import type { CairnExtension } from "./brain/Extensions.ts";
import { HarnessSeam } from "./brain/HarnessSeam.ts";
import type { ModelSource } from "./brain/ModelSource.ts";
import { PiDurableHarness } from "./brain/PiDurableHarness.ts";
import { ServerConfig } from "./Config.ts";
import { DatabaseLive } from "./db/DatabaseLive.ts";
import { ExecutorSweep } from "./executor/ExecutorSweep.ts";
import { ExtensionSet } from "./ExtensionSet.ts";
import { FEATURES } from "./Features.ts";
import type { Feature } from "./Features.ts";
import {
  CHECKPOINT_ENTRY_KIND,
  CheckpointCapture,
  CheckpointEntries,
  CheckpointEntryError,
} from "./git/CheckpointCapture.ts";
import { Diffs } from "./git/Diffs.ts";
import { Git } from "./git/Git.ts";
import { Health } from "./http/Health.ts";
import { HttpLive } from "./http/Http.ts";
import { BootData } from "./load/BootData.ts";
import { PeerPath } from "./load/PeerPath.ts";
import { MemoryWatch } from "./MemoryWatch.ts";
import { BridgeCwd } from "./models/BridgeCwdExtension.ts";
import { SessionHelloWithModels } from "./models/ModelHandlers.ts";
import { ModelHealthLive } from "./models/ModelHealth.ts";
import { PiModelSource } from "./models/PiModelSource.ts";
import { SettingsLive } from "./models/SettingsStore.ts";
import { FileSearch } from "./projects/FileSearch.ts";
import { FolderRules } from "./projects/FolderRules.ts";
import { ScratchProject } from "./projects/ScratchProject.ts";
import { Worktrees } from "./projects/Worktrees.ts";
import { SessionHelloWithPush } from "./push/PushHandlers.ts";
import { PushLayer } from "./push/PushLayer.ts";
import { ReachLive } from "./reach/ReachLayer.ts";
import { ReactorSet } from "./ReactorSet.ts";
import { handlersOf, servesEveryRpc } from "./rpc/Handlers.ts";
import { SessionHello } from "./rpc/SessionHandlers.ts";
import { ShellLayer } from "./shell/ShellLayer.ts";
import { ShellProjector } from "./shell/ShellProjector.ts";
import { Shutdown } from "./Shutdown.ts";
import { shutdownHooks } from "./ShutdownHooks.ts";
import { Skills } from "./skills/SkillsLayer.ts";
import { Subagents } from "./subagents/Subagents.ts";
import { BranchNames } from "./threads/BranchNames.ts";
import { bridgeStopHook } from "./threads/BridgeStopHook.ts";
import { LaunchStore } from "./threads/LaunchStore.ts";
import { StopHooks } from "./threads/StopHooks.ts";
import { ThreadLaunch } from "./threads/ThreadLaunch.ts";
import { Threads } from "./threads/Threads.ts";
import { ThreadTitles } from "./threads/ThreadTitles.ts";
import { TitleModel } from "./threads/TitleModel.ts";
import { TurnContentLive } from "./threads/TurnContentStages.ts";
import { BudgetBook } from "./usage/BudgetBook.ts";
import { BudgetGuard } from "./usage/BudgetGuard.ts";
import { Budgets } from "./usage/Budgets.ts";
import { ClaudeSignals } from "./usage/ClaudeSignals.ts";
import { SpendLedger } from "./usage/SpendLedger.ts";
import { WorkflowPushes } from "./workflows/WorkflowPushes.ts";
import { ChildWorkspaces } from "./workspaces/ChildWorkspaces.ts";

export const harnessLayersOf = (features: ReadonlyArray<Feature>) =>
  features.map((feature): Feature["harnessLayer"] => feature.harnessLayer);

export const appLayersOf = (features: ReadonlyArray<Feature>) =>
  features.map((feature): Feature["appLayer"] => feature.appLayer);

export const HandlersLayer = servesEveryRpc(handlersOf(FEATURES));

export class HarnessBoot extends Context.Service<
  HarnessBoot,
  { readonly resume: Effect.Effect<void> }
>()("cairn/server/AppLayer/HarnessBoot") {}

const Boot = BootLayer({
  repairs: runBootRepairs,
  resume: HarnessBoot.use((boot) => boot.resume),
});

const ShellLive = ShellLayer.pipe(Layer.provideMerge(DatabaseLive));

const ProjectsLive = Layer.mergeAll(
  FolderRules.layer,
  ScratchProject.layerNoDeps,
  FileSearch.layerNoDeps,
  ChildWorkspaces.layer
).pipe(
  Layer.provideMerge(Worktrees.layerNoDeps),
  Layer.provideMerge(Git.layer),
  Layer.provide(NodeServices.layer)
);

const SubagentsLive = Subagents.layer.pipe(
  Layer.provide(ChildWorkspaces.layer),
  Layer.provide(DatabaseLive)
);

export const ThreadsLive = Threads.layerNoDeps.pipe(
  Layer.provideMerge(ThreadLaunch.layerNoDeps),
  Layer.provideMerge(
    Layer.mergeAll(
      LaunchStore.layerNoDeps,
      TurnContentLive,
      StopHooks.layerFrom([bridgeStopHook]).pipe(
        Layer.provide(BridgeCwd.layer)
      ),
      ThreadTitles.layerNoDeps,
      BranchNames.layerNoDeps
    ).pipe(Layer.provide(TitleModel.layerFromSettings))
  ),
  Layer.provideMerge(AttachmentsLayer),
  Layer.provideMerge(ProjectsLive)
);

const BrainConfigLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;

    return BrainConfig.layerFrom(config.dataDir, config.backupCopyDir);
  })
);

export const withCatalog = <E, R>(models: Layer.Layer<ModelSource, E, R>) =>
  PiModelSource.layerFromModelSource.pipe(Layer.provideMerge(models));

export const PiDurableBrain = <Models = never>(options: {
  readonly models: Layer.Layer<ModelSource | Models>;
  readonly extraExtensions?: ReadonlyArray<CairnExtension>;
}) => {
  const resume = Layer.effect(
    HarnessBoot,
    Brain.useSync((brain) =>
      HarnessBoot.of({
        resume: brain.resume.pipe(
          Effect.catchTag("BrainUnavailable", (failure) =>
            Effect.logError("brain did not resume").pipe(
              Effect.annotateLogs({
                event: "brain_resume_failed",
                cause: failure.message,
              })
            )
          )
        ),
      })
    )
  );

  return Layer.mergeAll(
    resume,
    ReactorSet.layer,
    ...harnessLayersOf(FEATURES)
  ).pipe(
    Layer.provideMerge(PiDurableHarness.layer),
    Layer.provide(
      options.extraExtensions === undefined
        ? ExtensionSet.layer
        : ExtensionSet.withExtra(options.extraExtensions)
    ),
    Layer.provide(SubagentsLive),
    Layer.provideMerge(Skills.live),
    Layer.provideMerge(options.models),
    Layer.provide(BrainConfigLive)
  );
};

const CheckpointEntriesLive = Layer.effect(
  CheckpointEntries,
  HarnessSeam.useSync((harness) =>
    CheckpointEntries.of({
      write: (threadId, requestId, data) =>
        harness
          .write(threadId, {
            requestId,
            kind: CHECKPOINT_ENTRY_KIND,
            data: { ...data, files: data.files.map((file) => ({ ...file })) },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new CheckpointEntryError({
                  message: cause.message,
                  threadId,
                  cause,
                })
            )
          ),
    })
  )
);

const BudgetsLive = BudgetGuard.layerNoDeps.pipe(
  Layer.provideMerge(Budgets.layerNoDeps)
);

export const AppLayer = Layer.mergeAll(
  HttpLive,
  Boot,
  MemoryWatch.pipe(Layer.provide(NodeServices.layer)),
  ...appLayersOf(FEATURES)
).pipe(
  Layer.provide(HandlersLayer),
  Layer.provide(BootData),
  Layer.provide(
    SessionHelloWithPush.pipe(
      Layer.provide(
        SessionHelloWithModels.pipe(Layer.provide(SessionHello.layer))
      )
    )
  ),
  Layer.provide(PeerPath.layer),
  Layer.provide(ExecutorSweep.layerNoDeps),
  Layer.provide(Shutdown.layerFrom(shutdownHooks)),
  Layer.provide(Health.layer),
  Layer.provide(Diffs.layer),
  Layer.provideMerge(
    CheckpointCapture.layer.pipe(Layer.provide(CheckpointEntriesLive))
  ),
  Layer.provide(ShellProjector.layer.pipe(Layer.provide(ClaudeSignals))),
  Layer.provideMerge(ThreadsLive),
  Layer.provideMerge(BudgetsLive),
  Layer.provideMerge(SpendLedger.layerNoDeps),
  Layer.provideMerge(PushLayer),
  Layer.provideMerge(BudgetBook.layer),
  Layer.provideMerge(WorkflowPushes.layer),
  Layer.provideMerge(ReachLive),
  Layer.provide(SettingsLive),
  Layer.provideMerge(Layer.merge(ShellLive, ModelHealthLive))
);
