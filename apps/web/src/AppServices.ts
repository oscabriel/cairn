import { Layer } from "effect";

import { BrainAccess } from "./queries/BrainAccess.ts";
import {
  BrowseFolders,
  CloneRepo,
  ConnectBrains,
  ConnectProvider,
  CreateRepo,
  ExecutorStatusQuery,
  ForgetBrain,
  IssuePairingCode,
  LinkExecutor,
  LinkPeer,
  LoadEarlierTranscript,
  PairBrain,
  ProbeBrain,
  ProviderMethodsQuery,
  ReconnectBrain,
  RefreshProvider,
  SelectBrain,
  SlashCommandsQuery,
  SubmitTurn,
  SubscribePush,
} from "./queries/BrainCommands.ts";
import {
  ClearDraft,
  CopyText,
  LoadClient,
  MintId,
  NavigateTo,
  SaveClientSettings,
} from "./queries/ClientCommands.ts";
import { ConnectionSupervisor } from "./queries/ConnectionSupervisor.ts";
import { TranscriptQuery } from "./queries/TranscriptQuery.ts";

export const appCommands = Layer.mergeAll(
  LoadClient.layer,
  NavigateTo.layer,
  SaveClientSettings.layer,
  MintId.layer,
  CopyText.layer,
  ClearDraft.layer,
  ProbeBrain.layer,
  PairBrain.layer,
  SelectBrain.layer,
  ForgetBrain.layer,
  ReconnectBrain.layer,
  ConnectBrains.layer,
  ConnectProvider.layer,
  RefreshProvider.layer,
  LinkExecutor.layer,
  LinkPeer.layer,
  BrowseFolders.layer,
  CloneRepo.layer,
  CreateRepo.layer,
  IssuePairingCode.layer,
  SubscribePush.layer,
  SubmitTurn.layer,
  LoadEarlierTranscript.layer,
  ProviderMethodsQuery.layer,
  ExecutorStatusQuery.layer,
  SlashCommandsQuery.layer
).pipe(Layer.provideMerge(TranscriptQuery.layer));

export const appServices = appCommands.pipe(
  Layer.provideMerge(BrainAccess.layer),
  Layer.provideMerge(ConnectionSupervisor.layerNoDeps)
);
