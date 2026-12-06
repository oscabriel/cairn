import {
  FollowUpBehavior,
  SendShortcut,
} from "@cairn/client-logic/ComposerLogic";
import { ControlsMeasurement } from "@cairn/client-logic/FooterLayout";
import { AttachmentRef } from "@cairn/protocol/Attachments";
import { ProjectId, SubmissionId, ThreadId } from "@cairn/protocol/Ids";
import { ModelCatalog, ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import { BranchesResult, SearchEntriesResult } from "@cairn/protocol/Projects";
import { ProjectShell } from "@cairn/protocol/Shell";
import { SkillList } from "@cairn/protocol/Skills";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Message as AttachmentsMessage } from "../attachments/Message.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { EnvMode } from "../hero/ContextStrip.ts";
import { LastRead } from "../storage/TabChanges.ts";
import { ComposerSettings, Draft, Popover } from "./Model.ts";

export const SubmitIntent = Schema.Literals([
  "foreground",
  "alternate",
  "background",
]);

export type SubmitIntent = typeof SubmitIntent.Type;

export const MenuKey = Schema.Literals([
  "ArrowUp",
  "ArrowDown",
  "Enter",
  "Tab",
  "Escape",
]);

export type MenuKey = typeof MenuKey.Type;

export const HandedFiles = Schema.Union([
  AttachmentsMessage.cases.PastedFiles,
  AttachmentsMessage.cases.PastedText,
  AttachmentsMessage.cases.DroppedFiles,
  AttachmentsMessage.cases.PickedFiles,
]);

export type HandedFiles = typeof HandedFiles.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedDraft: { value: Schema.String },
  ChangedSelection: { start: Schema.Int, end: Schema.Int },
  FocusedEditor: {},
  BlurredEditor: {},
  PressedSubmitKey: { intent: SubmitIntent },
  PressedMenuKey: { key: MenuKey },
  PressedHistoryKey: { direction: Schema.Literals(["backward", "forward"]) },
  TypedOutsideEditor: { text: Schema.String },
  ClickedSend: { alternate: Schema.Boolean },
  ClickedStop: { clearQueue: Schema.Boolean },
  ClickedWithdraw: { submissionId: SubmissionId },

  HighlightedMenuItem: { id: Schema.String },
  PickedMenuItem: { id: Schema.String },

  OpenedPopover: { popover: Popover },
  ClosedPopover: {},
  ChangedPopoverQuery: { query: Schema.String },
  MovedPopoverHighlight: { id: Schema.String },
  PickedPickerProvider: { provider: Schema.String },
  PickedModel: { model: ModelRef },
  ToggledFavoriteModel: { key: Schema.String },
  PickedThinking: { level: ThinkingLevel },
  PickedRuntimeMode: { mode: RuntimeMode },
  PickedProject: { projectId: ProjectId },
  ClickedAddProject: {},
  ClickedStartWithoutProject: {},
  PickedEnvMode: { mode: EnvMode },
  PickedBranch: { branch: Schema.String },

  HandedToAttachments: { message: HandedFiles },

  MeasuredFooter: {
    width: Schema.Finite,
    hostWidth: Schema.Finite,
    measurement: ControlsMeasurement,
  },
  ChangedSoftwareKeyboard: { open: Schema.Boolean },

  ChangedContext: {},
  ReceivedAttachmentEvents: {},
  ReceivedRequests: {},
  ChangedAttachments: {},
  ChangedSettings: {
    sendShortcut: SendShortcut,
    followUpBehavior: FollowUpBehavior,
  },

  NeededModels: { epoch: Schema.Int },
  NeededSkills: { projectId: ProjectId },
  NeededBranches: { projectId: ProjectId },
  NeededHomeDraft: {},
  PaintedAfterScratch: {},

  DetectedPlatform: { isMac: Schema.Boolean },
  LoadedDrafts: {
    drafts: Schema.Record(Schema.String, Draft),
    tell: Schema.Boolean,
    read: Schema.Option(LastRead),
  },
  LoadedSettings: { settings: ComposerSettings },
  MintedHomeDraft: { draftId: ThreadId },
  ElapsedDraftDebounce: { version: Schema.Int },
  HidPage: {},
  CompletedSaveDrafts: {
    version: Schema.Int,
    written: Schema.Record(Schema.String, Draft),
    stored: Schema.Option(Schema.Record(Schema.String, Draft)),
    read: Schema.Option(LastRead),
  },
  ChangedStoredDrafts: {},

  SucceededModels: { epoch: Schema.Int, catalog: ModelCatalog },
  SucceededSkills: { projectId: ProjectId, list: SkillList },
  ElapsedPathSearchDebounce: { projectId: ProjectId, query: Schema.String },
  SucceededPathSearch: {
    projectId: ProjectId,
    query: Schema.String,
    result: SearchEntriesResult,
  },
  FailedPathSearch: {
    projectId: ProjectId,
    query: Schema.String,
    message: Schema.String,
  },
  SucceededBranches: { projectId: ProjectId, result: BranchesResult },
  SucceededScratch: { project: ProjectShell },
  PreparedTurn: {
    draftKey: Schema.String,
    item: OutboxItem,
    navigateTo: Schema.Option(Schema.String),
    attachments: Schema.Array(AttachmentRef),
  },
  FailedPrepareTurn: {
    draftKey: Schema.String,
    draft: Draft,
    attachments: Schema.Array(AttachmentRef),
    message: Schema.String,
  },
  FailedRequest: {
    draftKey: Schema.Option(Schema.String),
    message: Schema.String,
  },
  FailedLoad: {
    what: Schema.Literals(["models", "skills", "branches"]),
    projectId: Schema.Option(ProjectId),
    message: Schema.String,
  },
  CompletedRequest: {},
});

export type Message = typeof Message.Type;

export const ComposerEvents = UiSchema.TaggedEnum({
  Submitted: {
    draftKey: Schema.String,
    item: OutboxItem,
    navigateTo: Schema.Option(Schema.String),
    attachments: Schema.Array(AttachmentRef),
  },
  RequestedAddProject: {},
  ChoseDraftProject: { projectId: ProjectId },
  FoundUnreadDrafts: {},
  Focused: {},
  Blurred: {},
  Typed: {},
  ChangedDraftKey: { draftKey: Schema.Option(Schema.String) },
  ReportedDrafts: {
    projectId: Schema.Option(ProjectId),
    retryDraftIds: Schema.Array(Schema.String),
  },
});

export type ComposerEvents = typeof ComposerEvents.Type;
