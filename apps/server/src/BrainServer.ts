import { createServer } from "node:http";

import * as Domain from "@alchemy.run/domain";
import { Claude } from "@cairn/bridge/Claude";
import * as DomainSqlite from "@cairn/domain-sqlite/DomainSqlite";
import { DomainSqliteBackup } from "@cairn/domain-sqlite/DomainSqlite";
import { unreadViewsOf } from "@cairn/domain-sqlite/ViewHistory";
import { Cairn } from "@cairn/domain/Cairn";
import type { BrainId } from "@cairn/domain/Ids";
import { AttachmentIntake } from "@cairn/harness/attachments/AttachmentIntake";
import { AttachmentStage } from "@cairn/harness/attachments/AttachmentStage";
import { AttachmentStore } from "@cairn/harness/attachments/AttachmentStore";
import { ImagePrepare } from "@cairn/harness/attachments/ImagePrepare";
import { TextExtract } from "@cairn/harness/attachments/TextExtract";
import { Codemode } from "@cairn/harness/codemode/Codemode";
import { AgentDir } from "@cairn/harness/context/ContextSections";
import { SlashCommands } from "@cairn/harness/context/SlashCommands";
import { ChromiumPath, HtmlBrowser } from "@cairn/harness/html/HeadlessChrome";
import { HtmlRender } from "@cairn/harness/html/HtmlRender";
import { ExecutorMcp } from "@cairn/harness/mcp/ExecutorMcp";
import { OneShotRunner } from "@cairn/harness/oneshots/OneShots";
import { cairnExtensions } from "@cairn/harness/pi/CairnExtensions";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { PiStorage } from "@cairn/harness/pi/PiStorage";
import { ProviderPlaceHook } from "@cairn/harness/providers/ProviderPlace";
import {
  ExtraProviders,
  ProviderRegistry,
} from "@cairn/harness/providers/ProviderRegistry";
import { ApprovalGate } from "@cairn/harness/tools/ApprovalGate";
import { CodingTools, ReadOnlyRoots } from "@cairn/harness/tools/CodingTools";
import { GoalTools } from "@cairn/harness/tools/GoalTools";
import { HtmlRenderTools } from "@cairn/harness/tools/HtmlRenderTools";
import { ScheduleTools } from "@cairn/harness/tools/ScheduleTools";
import { SecretTools } from "@cairn/harness/tools/SecretTools";
import { SubagentTools } from "@cairn/harness/tools/SubagentTools";
import { ThreadReadTools } from "@cairn/harness/tools/ThreadReadTools";
import { TranscriptHub } from "@cairn/harness/transcript/TranscriptHub";
import { TranscriptStream } from "@cairn/harness/transcript/TranscriptStream";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { Context, Duration, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpServer, HttpServerRequest } from "effect/http";

import { AuthGate, AuthMiddlewareLive } from "./auth/AuthGate.ts";
import { SignedTokens } from "./auth/SignedTokens.ts";
import { BrainConfig } from "./config/BrainConfig.ts";
import type {
  BrainConfigInput,
  ResolvedBrainConfig,
} from "./config/BrainConfig.ts";
import { HandAccess } from "./hand/HandAccess.ts";
import { HandProbe } from "./hand/HandProbe.ts";
import { HandRegistry } from "./hand/HandRegistry.ts";
import { Hands } from "./hand/Hands.ts";
import { seedBrain } from "./model/BootSeed.ts";
import { DomainAccess, DomainModel } from "./model/DomainAccess.ts";
import { AttachmentSweep } from "./ops/AttachmentSweep.ts";
import {
  advertise,
  firstLanAddress,
  instanceLabel,
  localHostName,
} from "./ops/MdnsAdvertiser.ts";
import { RollingBackup } from "./ops/RollingBackup.ts";
import type { BackupReport } from "./ops/RollingBackup.ts";
import { AttachmentCleanupPortLive } from "./ports/AttachmentCleanupPortLive.ts";
import {
  BridgeClosing,
  BridgeStopHook,
  BridgeShutdown,
  BridgeStopPortLive,
} from "./ports/BridgeStopPortLive.ts";
import { CheckpointPortLive } from "./ports/CheckpointPortLive.ts";
import { DoneWhenPortLive } from "./ports/DoneWhenPortLive.ts";
import { DoneWhenRegistry } from "./ports/DoneWhenRegistry.ts";
import { HandPortLive } from "./ports/HandPortLive.ts";
import { JudgePortLive, JudgeWorkLive } from "./ports/JudgePortLive.ts";
import {
  PeerDelegationPortLive,
  PeerPlacements,
} from "./ports/PeerDelegationPortLive.ts";
import { PeerLink } from "./ports/PeerLink.ts";
import { LocalModels, PeerModelCatalogLive } from "./ports/PeerModelCatalog.ts";
import { ProjectRoots } from "./ports/ProjectRoots.ts";
import { ProviderAccountsLive } from "./ports/ProviderAccountsLive.ts";
import { PushKeys, PushPortLive, PushTransport } from "./ports/PushPortLive.ts";
import { TitlePortLive } from "./ports/TitlePortLive.ts";
import { WorkspacePortLive } from "./ports/WorkspacePortLive.ts";
import { ApprovalRequesterLive } from "./rim/ApprovalRequesterLive.ts";
import { abortBridgeSessions, BridgeSessions } from "./rim/BridgeSessions.ts";
import { CommitFeed } from "./rim/CommitFeedRim.ts";
import { GoalChecksLive } from "./rim/GoalChecksLive.ts";
import { GoalOperationsLive } from "./rim/GoalOperationsLive.ts";
import { HarnessAccess } from "./rim/HarnessAccess.ts";
import { HtmlRenderRegistrarLive } from "./rim/HtmlRenderRegistrarLive.ts";
import { ScheduleOperationsLive } from "./rim/ScheduleOperationsLive.ts";
import { SecretFilesLive } from "./rim/SecretFilesLive.ts";
import {
  rebindThreadRoles,
  SubagentOperationsLive,
} from "./rim/SubagentOperationsLive.ts";
import { ThreadReaderLive } from "./rim/ThreadReaderLive.ts";
import { ThreadSearch } from "./rim/ThreadSearch.ts";
import {
  WorkflowGatePortLive,
  WorkflowNodesLive,
} from "./rim/WorkflowBridge.ts";
import { WorkflowProposerLive } from "./rim/WorkflowProposerLive.ts";
import { DOMAIN_PATH } from "./routes/DomainRoutes.ts";
import { makeRouter } from "./routes/Router.ts";
import { TerminalSessions } from "./terminal/TerminalSessions.ts";
import { ContentSearch } from "./workspace/ContentSearch.ts";
import { FolderFiles } from "./workspace/FolderFiles.ts";
import { PathSearch } from "./workspace/PathSearch.ts";
import { ThreadFolders } from "./workspace/ThreadFolders.ts";

export type StoreKind = "sqlite" | "memory";

const MODEL_PRIME_LIMIT = Duration.seconds(10);

const ROLE_PASS_LIMIT = Duration.seconds(30);

export interface BrainServerOptions {
  readonly config: Option.Option<BrainConfigInput>;
  readonly domainStore: StoreKind;
  readonly harnessStore: StoreKind;
  readonly harnessModels: Option.Option<Layer.Layer<HarnessModels>>;
  readonly bridge: boolean;
  readonly agentDir: Option.Option<string>;
}

export const DEFAULT_BRAIN_SERVER_OPTIONS: BrainServerOptions = {
  config: Option.none(),
  domainStore: "sqlite",
  harnessStore: "sqlite",
  harnessModels: Option.none(),
  bridge: false,
  agentDir: Option.none(),
};

export const bridgeProvidersLayer = Layer.effectContext(
  Effect.gen(function* () {
    const claude = yield* Claude;
    const sessions = yield* BridgeSessions;

    return Context.make(ExtraProviders, [claude.provider]).pipe(
      Context.add(ProviderPlaceHook, (place) =>
        claude.noteConversation(place.sessionId, {
          cwd: place.cwd,
          threadId: place.threadId,
        })
      ),
      Context.add(BridgeClosing, claude.beginClosing),
      Context.add(
        BridgeStopHook,
        abortBridgeSessions(sessions, (sessionId, stoppedAt) =>
          claude.abortConversation(sessionId, stoppedAt)
        )
      )
    );
  })
).pipe(
  Layer.provide(Claude.layer),
  Layer.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))
);

export class BrainServer extends Context.Service<
  BrainServer,
  {
    readonly baseUrl: string;
    readonly wsUrl: string;
    readonly domainUrl: string;
    readonly brainId: BrainId;
    readonly config: ResolvedBrainConfig;
    readonly authGate: AuthGate["Service"];
    readonly vault: CredentialVault["Service"];
    readonly harness: PiHarness["Service"];
    readonly backupNow: Effect.Effect<BackupReport>;
  }
>()("cairn/server/BrainServer") {}

const configured = <A, E, R>(
  make: (config: ResolvedBrainConfig) => Layer.Layer<A, E, R>
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      return make(yield* BrainConfig);
    })
  );

export const dialHostOf = (listenHost: string): string => {
  if (listenHost === "0.0.0.0" || listenHost === "") {
    return "127.0.0.1";
  }

  return listenHost === "::" ? "[::1]" : listenHost;
};

const configLayer = (options: BrainServerOptions) =>
  Option.match(options.config, {
    onNone: () => BrainConfig.layer,
    onSome: BrainConfig.layerFrom,
  });

const basicsLayer = Layer.mergeAll(
  NodeServices.layer,
  SecureRandom.layerWebCrypto,
  FetchHttpClient.layer
);

const attachmentsLayer = configured((config) =>
  AttachmentIntake.layerNoDeps.pipe(
    Layer.provideMerge(AttachmentStage.layerNoDeps),
    Layer.provideMerge(AttachmentStore.layerAt(config.paths.attachments)),
    Layer.provide(Layer.mergeAll(ImagePrepare.layer, TextExtract.layer))
  )
);

const foundationLayer = Layer.mergeAll(
  DomainAccess.layer,
  attachmentsLayer,
  configured((config) => SignedTokens.layerAt(config.paths.signingKey)),
  HarnessAccess.layer,
  HandAccess.layer,
  HandRegistry.layer,
  HandProbe.layer,
  DoneWhenRegistry.layer,
  configured((config) =>
    CredentialVault.layerFile({ dataDir: config.dataDir })
  ),
  RollingBackup.layerNoSchedule
);

const domainPlatformLayer = (kind: StoreKind) =>
  kind === "memory"
    ? Domain.InMemory
    : configured((config) =>
        DomainSqlite.layer({
          domainPath: config.paths.domain,
          workflowsPath: config.paths.workflows,
          unreadViews: unreadViewsOf(Cairn),
        })
      );

const harnessStoreLayer = (kind: StoreKind) =>
  kind === "memory"
    ? PiStorage.layerMemory
    : configured((config) => PiStorage.layerSqlite(config.paths.brain));

const registryLayer = ProviderRegistry.layerNoDeps.pipe(
  Layer.provide(ProviderAccountsLive)
);

const harnessLayer = (options: BrainServerOptions) => {
  const models = Option.getOrElse(
    options.harnessModels,
    () => HarnessModels.layerProviderRegistry
  );
  const services = Layer.mergeAll(
    TranscriptHub.layer,
    ApprovalRequesterLive,
    WorkflowGatePortLive,
    WorkflowNodesLive
  );
  const readOnlyRoots = configured((config) =>
    Layer.succeed(ReadOnlyRoots, [config.paths.attachments])
  );
  const chromiumPath = configured((config) =>
    Layer.succeed(ChromiumPath, config.chromiumPath)
  );
  const htmlRender = HtmlRender.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        HtmlBrowser.layerNoDeps.pipe(Layer.provide(chromiumPath)),
        HtmlRenderRegistrarLive
      )
    )
  );
  const subagents = SubagentTools.layerNoDeps.pipe(
    Layer.provide(
      SubagentOperationsLive.pipe(
        Layer.provide(
          PeerModelCatalogLive.pipe(
            Layer.provide(Layer.mergeAll(LocalModels.layer, PeerLink.layer))
          )
        )
      )
    )
  );
  const proposer = WorkflowProposerLive.pipe(
    Layer.provide(
      PeerModelCatalogLive.pipe(
        Layer.provide(Layer.mergeAll(LocalModels.layer, PeerLink.layer))
      )
    )
  );
  const goals = GoalOperationsLive.pipe(
    Layer.provide(
      PeerModelCatalogLive.pipe(
        Layer.provide(Layer.mergeAll(LocalModels.layer, PeerLink.layer))
      )
    )
  );
  const tools = Layer.mergeAll(
    CodingTools.layerNoDeps.pipe(Layer.provide(readOnlyRoots)),
    Codemode.layerNoDeps.pipe(Layer.provide(proposer)),
    HtmlRenderTools.layerNoDeps.pipe(Layer.provide(htmlRender)),
    subagents,
    ScheduleTools.layerNoDeps.pipe(Layer.provide(ScheduleOperationsLive)),
    SecretTools.layerNoDeps.pipe(Layer.provide(SecretFilesLive)),
    ThreadReadTools.layerNoDeps.pipe(Layer.provide(ThreadReaderLive)),
    GoalTools.layerNoDeps.pipe(
      Layer.provide(Layer.merge(goals, GoalChecksLive))
    )
  ).pipe(Layer.provideMerge(services));
  const gated = ApprovalGate.layerNoDeps.pipe(Layer.provideMerge(tools));
  const agentDir = Layer.succeed(AgentDir, options.agentDir);
  const harness = PiHarness.layerNoDeps.pipe(
    Layer.provide(cairnExtensions().pipe(Layer.provide(agentDir))),
    Layer.provideMerge(SlashCommands.layerNoDeps.pipe(Layer.provide(agentDir))),
    Layer.provideMerge(gated),
    Layer.provide(
      Layer.mergeAll(
        harnessStoreLayer(options.harnessStore),
        ProjectRoots.conversationCwd
      )
    ),
    Layer.provideMerge(models)
  );
  const transcript = TranscriptStream.layerNoDeps.pipe(
    Layer.provideMerge(PiHarness.transcriptSource)
  );

  return Layer.mergeAll(transcript, PiHarness.piHarnessPort).pipe(
    Layer.provideMerge(harness)
  );
};

const portsLayer = Layer.mergeAll(
  AttachmentCleanupPortLive,
  DoneWhenPortLive.pipe(Layer.provide(DoneWhenRegistry.commands)),
  CheckpointPortLive,
  PeerDelegationPortLive,
  HandPortLive,
  BridgeStopPortLive,
  PushPortLive,
  PeerModelCatalogLive,
  TitlePortLive,
  JudgePortLive.pipe(Layer.provide(JudgeWorkLive))
).pipe(
  Layer.provide(ThreadFolders.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      LocalModels.layer,
      PeerPlacements.layer,
      PeerLink.layer,
      Hands.layer,
      PushKeys.layer,
      PushTransport.layerFetch
    )
  )
);

const httpLayer = Layer.unwrap(
  Effect.map(makeRouter, (router) =>
    HttpServer.serve()(
      Effect.gen(function* () {
        return yield* router(yield* HttpServerRequest.HttpServerRequest);
      })
    )
  )
).pipe(
  Layer.provide(
    Layer.mergeAll(
      FolderFiles.layer,
      PathSearch.layer,
      ContentSearch.layer,
      ThreadSearch.layer,
      TerminalSessions.layer
    ).pipe(Layer.provideMerge(ThreadFolders.layer))
  )
);

const mdnsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* BrainConfig;
    const server = yield* HttpServer.HttpServer;

    if (!config.mdns) {
      return;
    }

    const port =
      server.address._tag === "UnixPathAddress"
        ? config.port
        : server.address.port;

    yield* advertise({
      instance: instanceLabel(config.name),
      host: localHostName(),
      port,
      address: firstLanAddress(),
      txt: {
        brainId: config.brainId,
        protocol: "1",
        version: config.version,
      },
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not advertise the brain over mDNS", cause)
      )
    );
  })
);

const brainServerLayer = Layer.effect(
  BrainServer,
  Effect.gen(function* () {
    const config = yield* BrainConfig;
    const server = yield* HttpServer.HttpServer;
    const authGate = yield* AuthGate;
    const vault = yield* CredentialVault;
    const harness = yield* PiHarness;
    const backup = yield* RollingBackup;
    const domainBackup = yield* Effect.serviceOption(DomainSqliteBackup);
    const commits = yield* CommitFeed;
    const port =
      server.address._tag === "UnixPathAddress"
        ? config.port
        : server.address.port;
    const authority = `${dialHostOf(config.listenHost)}:${String(port)}`;
    const baseUrl = `http://${authority}`;
    const wsUrl = `ws://${authority}`;

    yield* seedBrain(config);

    yield* rebindThreadRoles.pipe(
      Effect.timeoutOption(ROLE_PASS_LIMIT),
      Effect.catchCause((cause) =>
        Effect.logWarning("the thread role pass failed", cause)
      )
    );

    yield* harness.primeModels.pipe(
      Effect.timeoutOption(MODEL_PRIME_LIMIT),
      Effect.catchCause((cause) =>
        Effect.logWarning("the models could not be primed", cause)
      )
    );

    yield* commits.bootReconcile.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the boot reconcile failed", cause)
      ),
      Effect.forkScoped
    );

    yield* Effect.logInfo("brain listening").pipe(
      Effect.annotateLogs({ brainId: config.brainId, baseUrl })
    );

    return BrainServer.of({
      baseUrl,
      wsUrl,
      domainUrl: `${baseUrl}${DOMAIN_PATH}`,
      brainId: config.brainId,
      config,
      authGate,
      vault,
      harness,
      backupNow: backup.backupNow(domainBackup),
    });
  })
);

export const brainServer = (
  options: BrainServerOptions = DEFAULT_BRAIN_SERVER_OPTIONS
) => {
  const platform = domainPlatformLayer(options.domainStore).pipe(
    Layer.provide(RollingBackup.bootPass)
  );
  const harness = harnessLayer(options);
  const kit = Layer.mergeAll(
    harness,
    ExecutorMcp.layer,
    OneShotRunner.layer,
    WorkspacePortLive
  ).pipe(
    Layer.provideMerge(registryLayer),
    Layer.provideMerge(ProjectRoots.layer)
  );
  const model = Layer.mergeAll(DomainModel, AuthMiddlewareLive).pipe(
    Layer.provideMerge(portsLayer),
    Layer.provideMerge(kit),
    Layer.provideMerge(platform),
    Layer.provideMerge(AuthGate.layer)
  );
  const filled = Layer.mergeAll(
    DomainAccess.fillFromModel,
    HarnessAccess.fillFromHarness,
    HandAccess.fillFromHands,
    CommitFeed.layer,
    RollingBackup.schedule,
    AttachmentSweep
  ).pipe(Layer.provideMerge(model));
  const listening = Layer.mergeAll(
    httpLayer,
    mdnsLayer,
    brainServerLayer,
    BridgeShutdown
  ).pipe(
    Layer.provideMerge(filled),
    Layer.provideMerge(
      configured((config) =>
        NodeHttpServer.layer(() => createServer(), {
          host: config.listenHost,
          port: config.port,
        })
      )
    )
  );

  const brain = listening.pipe(
    Layer.provideMerge(foundationLayer),
    Layer.provideMerge(configLayer(options)),
    Layer.provideMerge(basicsLayer)
  );

  const bridged = options.bridge
    ? brain.pipe(Layer.provide(bridgeProvidersLayer))
    : brain;

  return bridged.pipe(Layer.provideMerge(BridgeSessions.layer));
};
