import type { KeybindingCommand } from "@cairn/client-logic/Keybindings";
import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { BrowseResult } from "@cairn/protocol/Projects";
import { PreviousThreadsPage, ThreadShell } from "@cairn/protocol/Shell";
import { ShellCommand } from "@cairn/protocol/ShellCommands";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { OutboxItem } from "../connection/Outbox.ts";
import { ChildGroup, ManageAction, ManagedGroup, MenuTarget } from "./Model.ts";

export const ShortcutCommand = Schema.Literals([
  "chat.new",
  "thread.previous",
  "thread.next",
] satisfies ReadonlyArray<KeybindingCommand>);

export type ShortcutCommand = typeof ShortcutCommand.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedProps: {},
  Ticked: { nowMs: Schema.Finite },
  DetectedPlatform: { isMac: Schema.Boolean },
  CompletedSetBadge: {},
  MintedVisit: { command: ShellCommand },
  PressedShortcut: { command: ShortcutCommand },
  PreparedDraft: { draftId: ThreadId },

  ClickedProject: { projectId: ProjectId },
  ClickedThread: { threadId: ThreadId },
  ClickedStartProjectThread: { projectId: ProjectId },
  PreparedProjectDraft: { projectId: ProjectId, draftId: ThreadId },
  ClickedAddProject: {},
  ChangedAddProjectFolder: { value: Schema.String },
  ClickedBrowseFolder: { path: Schema.String },
  ReceivedFolders: { request: Schema.Int, result: BrowseResult },
  FailedFolders: { request: Schema.Int, message: Schema.String },
  SubmittedAddProject: {},
  ClickedCancelAddProject: {},
  AddedProject: { folder: Schema.String },
  FailedAddProject: { folder: Schema.String, message: Schema.String },
  FoundAddedProject: { projectId: ProjectId },

  ClickedUsage: {},
  ClickedSettings: {},
  ClickedOpenSheet: {},
  ClickedCloseSheet: {},

  LoadedFavicon: { projectId: ProjectId },
  FailedFavicon: { projectId: ProjectId },

  ClickedRefresh: {},
  ChangedRefreshText: { value: Schema.String },
  ClickedConfirmRefresh: {},
  ClickedCancelRefresh: {},
  PreparedRefresh: { item: OutboxItem, threadId: ThreadId },

  PressedScratchShortcut: {},
  PressedEscape: {},
  ClickedScratchButton: {},
  ClickedCloseScratch: {},
  ClickedClearScratch: {},
  PreparedScratchClear: { item: OutboxItem },
  LoadedScratch: { threadId: Schema.Option(ThreadId) },
  CompletedSaveScratch: {},

  ChangedWidth: { isWide: Schema.Boolean },

  ClickedWork: {},
  ClickedCloseWork: {},
  ClickedPreviousChildren: {},
  ClickedMoreChildren: { group: ChildGroup },
  ClickedStopChild: { threadId: ThreadId },
  BlurredStop: {},
  LapsedStop: { key: Schema.String },
  StoppedChild: { threadId: ThreadId },
  FailedStopChild: { threadId: ThreadId, message: Schema.String },
  ClickedStopWorkflow: {
    threadId: ThreadId,
    workflowId: Schema.String,
    nodeId: Schema.Option(Schema.String),
  },
  StoppedWorkflow: { key: Schema.String },
  FailedStopWorkflow: { key: Schema.String, message: Schema.String },
  ClickedDismissWorkFailure: {},

  ClickedRestingThreads: {},
  ClickedMoreManaged: { group: ManagedGroup },

  ClickedPreviousThreads: {},
  ClickedMorePreviousThreads: {},
  ReceivedPreviousThreads: {
    request: Schema.Int,
    page: PreviousThreadsPage,
    more: Schema.Boolean,
  },
  FailedPreviousThreads: { request: Schema.Int, message: Schema.String },
  ClickedPreviousThread: { thread: ThreadShell },
  LookedUpEarlierThread: {
    threadId: ThreadId,
    thread: Schema.Option(ThreadShell),
  },
  ClickedOpenProjectThread: { projectId: ProjectId },

  ClickedMenu: { target: MenuTarget },
  ClickedCloseMenu: {},
  ClickedManage: { action: ManageAction },
  ChangedManageText: { value: Schema.String },
  ClickedConfirmManage: {},
  ClickedCancelManage: {},
  CompletedManage: { action: ManageAction },
  FailedManage: { message: Schema.String },

  ClickedGoal: {},
  ClickedCloseGoal: {},
  ClickedMarkCriterion: {
    threadId: ThreadId,
    criterionId: Schema.String,
    ok: Schema.Boolean,
  },
  MarkedCriterion: { criterionId: Schema.String },
  FailedMarkCriterion: { criterionId: Schema.String, message: Schema.String },
  ClickedDismissGoalFailure: {},
});

export type Message = typeof Message.Type;

export const Events = UiSchema.TaggedEnum({
  RequestedOutbox: {
    item: OutboxItem,
    navigateTo: Schema.Option(Schema.String),
  },
  RequestedNavigate: { url: Schema.String },
  RequestedDispatch: { command: ShellCommand },
  RequestedProjectDraft: { projectId: ProjectId, draftId: ThreadId },
  ChangedScratch: { isOpen: Schema.Boolean, threadId: Schema.Option(ThreadId) },
});

export type Events = typeof Events.Type;
