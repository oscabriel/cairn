// The composer's Messages and the Events it hands its parent. Editor facts come from the
// `ComposerInput` Mount (Editor.ts), measurements from the footer Mount, results from the
// composer's Commands, the parent's changes from its keyed Subscriptions (`ChangedContext`,
// `ReceivedAttachmentEvents`, `ReceivedRequests`), and the rest from clicks in its view.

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

/** What a send key or button asks for. */
export const SubmitIntent = Schema.Literals([
  "foreground",
  "alternate",
  "background",
]);

export type SubmitIntent = typeof SubmitIntent.Type;

/** A key the editor hands to the open `/`, `@` or `$` menu. */
export const MenuKey = Schema.Literals([
  "ArrowUp",
  "ArrowDown",
  "Enter",
  "Tab",
  "Escape",
]);

export type MenuKey = typeof MenuKey.Type;

/** The files the composer hands the attachments component: pasted, dropped or picked. */
export const HandedFiles = Schema.Union([
  AttachmentsMessage.cases.PastedFiles,
  AttachmentsMessage.cases.PastedText,
  AttachmentsMessage.cases.DroppedFiles,
  AttachmentsMessage.cases.PickedFiles,
]);

export type HandedFiles = typeof HandedFiles.Type;

/** Everything the composer reacts to. */
export const Message = UiSchema.TaggedEnum({
  /** The editor's text changed. Its selection follows in `ChangedSelection`. */
  ChangedDraft: { value: Schema.String },
  ChangedSelection: { start: Schema.Int, end: Schema.Int },
  FocusedEditor: {},
  BlurredEditor: {},
  PressedSubmitKey: { intent: SubmitIntent },
  PressedMenuKey: { key: MenuKey },
  /** ArrowUp on the first line or ArrowDown on the last, with nothing selected. */
  PressedHistoryKey: { direction: Schema.Literals(["backward", "forward"]) },
  /** A printable key pressed with focus outside any field: it starts typing into the composer. */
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
  /** A provider (or "favorites") picked on the model picker's rail. */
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

  /**
   * Files pasted, dropped or picked on the composer, or a long paste folded into a file: the
   * composer hands them to the attachments component above it.
   */
  HandedToAttachments: { message: HandedFiles },

  MeasuredFooter: {
    width: Schema.Finite,
    hostWidth: Schema.Finite,
    measurement: ControlsMeasurement,
  },
  ChangedSoftwareKeyboard: { open: Schema.Boolean },

  /** The parent's context changed: the update reads it from the props (`inform`). */
  ChangedContext: {},
  /** The parent passed attachment events the composer has not handled yet. */
  ReceivedAttachmentEvents: {},
  /** The parent passed requests the composer has not handled yet. */
  ReceivedRequests: {},
  /** The attachments component's Model changed: the update reads it as it is now. */
  ChangedAttachments: {},
  /** The settings page's Send shortcut and Follow-up behaviour, once this device's have loaded. */
  ChangedSettings: {
    sendShortcut: SendShortcut,
    followUpBehavior: FollowUpBehavior,
  },

  /** The models are not loaded for this connection yet. */
  NeededModels: { epoch: Schema.Int },
  /** The skills of the target's project are not loaded yet. */
  NeededSkills: { projectId: ProjectId },
  /** The branches of the draft's folder project are not loaded yet. */
  NeededBranches: { projectId: ProjectId },
  /** The home hero has no draft id yet. */
  NeededHomeDraft: {},
  /** The page painted after the scratch overlay closed: the page's editor takes the keyboard back. */
  PaintedAfterScratch: {},

  DetectedPlatform: { isMac: Schema.Boolean },
  /**
   * `tell`: storage also holds drafts this build cannot decode, kept as they are, that no load told
   * the user about. `read`: when, none when storage refused.
   */
  LoadedDrafts: {
    drafts: Schema.Record(Schema.String, Draft),
    tell: Schema.Boolean,
    read: Schema.Option(LastRead),
  },
  LoadedSettings: { settings: ComposerSettings },
  MintedHomeDraft: { draftId: ThreadId },
  ElapsedDraftDebounce: { version: Schema.Int },
  HidPage: {},
  /**
   * Drafts up to `version` were written as `written`; `stored` is what storage held afterwards, with
   * other tabs' drafts, read at `read`, or none when storage refused.
   */
  CompletedSaveDrafts: {
    version: Schema.Int,
    written: Schema.Record(Schema.String, Draft),
    stored: Schema.Option(Schema.Record(Schema.String, Draft)),
    read: Schema.Option(LastRead),
  },
  /** Another tab wrote the drafts. */
  ChangedStoredDrafts: {},

  SucceededModels: { epoch: Schema.Int, catalog: ModelCatalog },
  SucceededSkills: { projectId: ProjectId, list: SkillList },
  ElapsedPathSearchDebounce: { projectId: ProjectId, query: Schema.String },
  SucceededPathSearch: {
    projectId: ProjectId,
    query: Schema.String,
    result: SearchEntriesResult,
  },
  /** The `@` search for `query` failed; the menu stops waiting and says why. */
  FailedPathSearch: {
    projectId: ProjectId,
    query: Schema.String,
    message: Schema.String,
  },
  SucceededBranches: { projectId: ProjectId, result: BranchesResult },
  SucceededScratch: { project: ProjectShell },
  /**
   * The turn sent from the draft at `draftKey` is ready to go: ids minted (and the scratch project
   * made, for a projectless launch); `attachments` are the refs it carries, kept to restore it if
   * refused.
   */
  PreparedTurn: {
    draftKey: Schema.String,
    item: OutboxItem,
    navigateTo: Schema.Option(Schema.String),
    attachments: Schema.Array(AttachmentRef),
  },
  /** Sending could not start; the draft at `draftKey` and its attachments go back as they were. */
  FailedPrepareTurn: {
    draftKey: Schema.String,
    draft: Draft,
    attachments: Schema.Array(AttachmentRef),
    message: Schema.String,
  },
  /** A request failed; `draftKey` is the draft that made it, whose composer shows why. */
  FailedRequest: {
    draftKey: Schema.Option(Schema.String),
    message: Schema.String,
  },
  /** A list the composer loads in the background could not be read; the surface that needs it says so. */
  FailedLoad: {
    what: Schema.Literals(["models", "skills", "branches"]),
    projectId: Schema.Option(ProjectId),
    message: Schema.String,
  },
  /** A thread control (stop, withdraw, configure) was taken; the thread's stream shows the rest. */
  CompletedRequest: {},
});

export type Message = typeof Message.Type;

/** What the composer tells its parent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  /**
   * Queue this mutation in the outbox, then go to `navigateTo` when there is one. `attachments` are
   * the refs the turn carries, which the parent keeps until the brain has the turn; `draftKey` is
   * the draft it was sent from (the scratch overlay's for a scratch turn, wherever the composer is
   * now).
   */
  Submitted: {
    draftKey: Schema.String,
    item: OutboxItem,
    navigateTo: Schema.Option(Schema.String),
    attachments: Schema.Array(AttachmentRef),
  },
  /** The hero's "Add project" was chosen; the shell owns the add-project picker. */
  RequestedAddProject: {},
  /** The hero's project picker chose this project for the draft; the shell's rail follows it. */
  ChoseDraftProject: { projectId: ProjectId },
  /** Storage holds drafts this build cannot decode, not told about yet; the parent's notice says so. */
  FoundUnreadDrafts: {},
  /**
   * The editor gained or lost focus, or the user typed into the draft: the request card's typing
   * guard holds a request back while the user types (W-1).
   */
  Focused: {},
  Blurred: {},
  Typed: {},
  /**
   * The draft the composer edits now changed: the parent passes it to the attachments component
   * above the composer (`AttachmentsContext`), so files land in the open draft.
   */
  ChangedDraftKey: { draftKey: Schema.Option(Schema.String) },
  /**
   * The project the open draft launches in (none outside a draft), or the retry drafts the composer
   * holds (`retryDraftId`), changed: the shell's rail follows the draft's project (U-21), and a
   * failed launch's line links to the retry draft its first message went back to.
   */
  ReportedDrafts: {
    projectId: Schema.Option(ProjectId),
    retryDraftIds: Schema.Array(Schema.String),
  },
});

export type ComposerEvents = typeof ComposerEvents.Type;
