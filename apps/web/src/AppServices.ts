import { Layer } from "effect";

import { ComposerInbox, PutInComposer } from "./domain/ComposerInbox.ts";
import { PrefetchThread } from "./features/shell/ThreadPrefetch.ts";
import {
  AttachmentQueue,
  ReleaseAttachments,
  StageAttachment,
  UploadAttachment,
} from "./features/thread/AttachmentQueue.ts";
import {
  ChangeReviewComments,
  ReviewComments,
} from "./features/thread/changes/ReviewComments.ts";
import { DownloadFolderFile } from "./features/thread/DownloadFolderFile.ts";
import { FindRequests, OpenFindAt } from "./features/thread/FindRequests.ts";
import { AddImageToChat } from "./features/thread/ImageAnnotation.ts";
import {
  PanelRequests,
  RequestPanel,
} from "./features/thread/PanelRequests.ts";
import { StashDraft, UnstashDraft } from "./features/thread/PromptStash.ts";
import {
  ControlReading,
  ReadAloud,
  ReadRowAloud,
  SetReadingSpeed,
} from "./features/thread/ReadAloud.ts";
import { TerminalLayouts } from "./features/thread/terminal/TerminalLayouts.ts";
import {
  CloseTerminal,
  RequestTerminal,
  TerminalRequests,
} from "./features/thread/terminal/TerminalRequests.ts";
import { ThreadMemory } from "./features/thread/ThreadMemory.ts";
import { ThreadToolsQuery } from "./features/thread/ThreadToolsSheet.ts";
import { StopBackgroundCommand } from "./queries/BackgroundCommandCalls.ts";
import { BrainAccess } from "./queries/BrainAccess.ts";
import { BrainClock } from "./queries/BrainClock.ts";
import {
  BrowseFolders,
  ChangeQueuedMessage,
  ClearQueue,
  CloneRepo,
  ConnectBrains,
  ConnectProvider,
  CreateRepo,
  DownloadAttachment,
  ExecutorStatusQuery,
  ForgetBrain,
  IssuePairingCode,
  LinkExecutor,
  LinkPeer,
  LoadEarlierTranscript,
  LoadTranscriptThrough,
  PairBrain,
  ProbeBrain,
  ProviderMethodsQuery,
  ReconnectBrain,
  RefreshProvider,
  SelectBrain,
  SlashCommandsQuery,
  SubmitTurn,
  SubscribePush,
  ThreadFindQuery,
  ThreadSearchQuery,
  VerifyDraftAttachments,
} from "./queries/BrainCommands.ts";
import { ChangesQuery, FilePatchQuery } from "./queries/ChangesQueries.ts";
import {
  CarryDraft,
  ClearDraft,
  CopyText,
  LoadClient,
  MintId,
  NavigateTo,
  RecallThinking,
  RedirectTo,
  RememberThinking,
  SaveClientSettings,
} from "./queries/ClientCommands.ts";
import { ConnectionSupervisor } from "./queries/ConnectionSupervisor.ts";
import {
  AttachmentPreviewQuery,
  ContentSearchQuery,
  FilePreviewQuery,
  PathSearchQuery,
} from "./queries/FileQueries.ts";
import { handCommands } from "./queries/HandCalls.ts";
import { ProjectFavicons } from "./queries/ProjectFavicons.ts";
import {
  CommitsQuery,
  ReviewPatchQuery,
  ReviewQuery,
} from "./queries/ReviewQueries.ts";
import { TranscriptQuery } from "./queries/TranscriptQuery.ts";

export const appCommands = Layer.mergeAll(
  LoadClient.layer,
  NavigateTo.layer,
  RedirectTo.layer,
  SaveClientSettings.layer,
  RecallThinking.layer,
  RememberThinking.layer,
  MintId.layer,
  CopyText.layer,
  ClearDraft.layer,
  CarryDraft.layer,
  StashDraft.layer,
  UnstashDraft.layer,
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
  handCommands,
  BrowseFolders.layer,
  CloneRepo.layer,
  CreateRepo.layer,
  IssuePairingCode.layer,
  SubscribePush.layer,
  SubmitTurn.layer,
  ChangeQueuedMessage.layer,
  ClearQueue.layer,
  StopBackgroundCommand.layer,
  LoadEarlierTranscript.layer,
  LoadTranscriptThrough.layer,
  ThreadFindQuery.layer,
  ThreadSearchQuery.layer,
  PrefetchThread.layer,
  ProviderMethodsQuery.layer,
  ExecutorStatusQuery.layer,
  SlashCommandsQuery.layer,
  FilePreviewQuery.layer,
  AttachmentPreviewQuery.layer,
  PathSearchQuery.layer,
  ContentSearchQuery.layer,
  ChangesQuery.layer,
  FilePatchQuery.layer,
  ReviewQuery.layer,
  CommitsQuery.layer,
  ThreadToolsQuery.layer,
  ReviewPatchQuery.layer,
  VerifyDraftAttachments.layer,
  DownloadAttachment.layer,
  DownloadFolderFile.layer,
  StageAttachment.layer,
  UploadAttachment.layer,
  ReleaseAttachments.layer,
  RequestPanel.layer,
  OpenFindAt.layer,
  PutInComposer.layer,
  AddImageToChat.layer,
  ChangeReviewComments.layer,
  RequestTerminal.layer,
  CloseTerminal.layer,
  ReadRowAloud.layer,
  ControlReading.layer,
  SetReadingSpeed.layer
).pipe(
  Layer.provideMerge(TranscriptQuery.layer),
  Layer.provideMerge(AttachmentQueue.layerNoDeps),
  Layer.provideMerge(PanelRequests.layer),
  Layer.provideMerge(FindRequests.layer),
  Layer.provideMerge(TerminalRequests.layer),
  Layer.provideMerge(ReviewComments.layer),
  Layer.provideMerge(ComposerInbox.layer),
  Layer.provideMerge(ReadAloud.layer)
);

export const appServices = Layer.mergeAll(
  appCommands,
  ProjectFavicons.layer,
  ThreadMemory.layer,
  TerminalLayouts.layer
).pipe(
  Layer.provideMerge(BrainAccess.layer),
  Layer.provideMerge(ConnectionSupervisor.layerNoDeps),
  Layer.provideMerge(BrainClock.layer)
);
