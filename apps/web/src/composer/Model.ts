import {
  FollowUpBehavior,
  SendShortcut,
} from "@cairn/client-logic/ComposerLogic";
import { ComposerPromptHistoryPosition } from "@cairn/client-logic/ComposerPromptHistory";
import { ComposerTrigger } from "@cairn/client-logic/ComposerTrigger";
import { ControlsLayout } from "@cairn/client-logic/FooterLayout";
import { AttachmentRef } from "@cairn/protocol/Attachments";
import { AttachmentId, ProjectId, ThreadId } from "@cairn/protocol/Ids";
import {
  ModelCatalog,
  ModelDefaults,
  ModelRef,
  ThinkingLevel,
} from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import { BranchesResult, SearchEntry } from "@cairn/protocol/Projects";
import { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { SkillSummary } from "@cairn/protocol/Skills";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Events as AttachmentsEvents } from "../attachments/Message.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { EnvMode } from "../hero/ContextStrip.ts";
import { LastRead } from "../storage/TabChanges.ts";

export const ComposerTarget = UiSchema.TaggedEnum({
  None: {},
  Home: {},
  Draft: { draftId: Schema.String },
  Thread: { threadId: ThreadId },
  Scratch: { threadId: Schema.Option(ThreadId) },
});

export type ComposerTarget = typeof ComposerTarget.Type;

export const ComposerContext = Schema.Struct({
  target: ComposerTarget,
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  live: Schema.Boolean,
  projects: Schema.Array(ProjectShell),
  thread: Schema.Option(ThreadShell),
  inbox: Schema.Option(Schema.Json),
  prompts: Schema.Array(
    Schema.Struct({ id: Schema.String, prompt: Schema.String })
  ),
  defaults: Schema.Option(ModelDefaults),
});

export type ComposerContext = typeof ComposerContext.Type;

export const emptyContext: ComposerContext = {
  target: ComposerTarget.None(),
  epoch: 0,
  hasClient: false,
  live: false,
  projects: [],
  thread: Option.none(),
  inbox: Option.none(),
  prompts: [],
  defaults: Option.none(),
};

export const Draft = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(AttachmentId),
  model: Schema.Option(ModelRef),
  thinking: Schema.Option(ThinkingLevel),
  runtimeMode: RuntimeMode,
  projectId: Schema.Option(ProjectId),
  envMode: EnvMode,
  baseBranch: Schema.Option(Schema.String),
});

export type Draft = typeof Draft.Type;

export const emptyDraft: Draft = {
  text: "",
  attachments: [],
  model: Option.none(),
  thinking: Option.none(),
  runtimeMode: "full-access",
  projectId: Option.none(),
  envMode: "local",
  baseBranch: Option.none(),
};

export const ComposerSettings = Schema.Struct({
  sendShortcut: SendShortcut,
  followUpBehavior: FollowUpBehavior,
  favoriteModels: Schema.Array(Schema.String),
});

export type ComposerSettings = typeof ComposerSettings.Type;

export const defaultSettings: ComposerSettings = {
  sendShortcut: "enter",
  followUpBehavior: "queue",
  favoriteModels: [],
};

export const Popover = UiSchema.TaggedEnum({
  ModelPicker: {
    query: Schema.String,
    highlighted: Schema.Option(Schema.String),
    provider: Schema.Option(Schema.String),
  },
  Thinking: {},
  RuntimeMode: {},
  Overflow: {},
  Project: { query: Schema.String, highlighted: Schema.Option(Schema.String) },
  EnvMode: {},
  Branch: { query: Schema.String },
});

export type Popover = typeof Popover.Type;

export const TriggerMenu = Schema.Struct({
  trigger: ComposerTrigger,
  highlighted: Schema.Option(Schema.String),
  highlightedKey: Schema.Option(Schema.String),
});

export type TriggerMenu = typeof TriggerMenu.Type;

export const PathSearch = Schema.Struct({
  projectId: Schema.Option(ProjectId),
  query: Schema.String,
  pending: Schema.Option(Schema.String),
  entries: Schema.Array(SearchEntry),
  error: Schema.Option(Schema.String),
});

export type PathSearch = typeof PathSearch.Type;

export const Selection = Schema.Struct({ start: Schema.Int, end: Schema.Int });

export type Selection = typeof Selection.Type;

export const FooterState = Schema.Struct({
  width: Schema.Option(Schema.Finite),
  layout: ControlsLayout,
});

export type FooterState = typeof FooterState.Type;

export const ComposerNotice = Schema.Struct({
  draftKey: Schema.Option(Schema.String),
  text: Schema.String,
});

export type ComposerNotice = typeof ComposerNotice.Type;

export const Model = Schema.Struct({
  context: ComposerContext,
  drafts: Schema.Record(Schema.String, Draft),
  draftsLoaded: Schema.Boolean,
  storedDrafts: Schema.Record(Schema.String, Draft),
  storedDraftsRead: Schema.Option(LastRead),
  sending: Schema.Record(Schema.String, Draft),
  draftsVersion: Schema.Int,
  savedVersion: Schema.Int,
  homeDraftId: Schema.Option(Schema.String),
  settings: ComposerSettings,
  isMac: Schema.Boolean,
  softKeyboardOpen: Schema.Boolean,
  focused: Schema.Boolean,
  refocusAfterScratch: Schema.Boolean,
  selection: Selection,
  triggerMenu: Schema.Option(TriggerMenu),
  dismissedTrigger: Schema.Option(Schema.String),
  pathSearch: PathSearch,
  skills: Schema.Option(
    Schema.Struct({ projectId: ProjectId, list: Schema.Array(SkillSummary) })
  ),
  catalog: Schema.Option(ModelCatalog),
  catalogError: Schema.Option(Schema.String),
  branches: Schema.Option(
    Schema.Struct({ projectId: ProjectId, result: BranchesResult })
  ),
  popover: Schema.Option(Popover),
  history: Schema.Option(ComposerPromptHistoryPosition),
  footer: FooterState,
  notice: Schema.Option(ComposerNotice),
  handledAttachmentEvent: Schema.Int,
  handledRequest: Schema.Int,
  reportedDraftKey: Schema.Option(Schema.String),
  reportedDrafts: Schema.Option(
    Schema.Struct({
      projectId: Schema.Option(ProjectId),
      retryDraftIds: Schema.Array(Schema.String),
    })
  ),
  reconciled: Schema.Boolean,
});

export type Model = typeof Model.Type;

export const initial: Model = {
  context: emptyContext,
  drafts: {},
  draftsLoaded: false,
  storedDrafts: {},
  storedDraftsRead: Option.none(),
  sending: {},
  draftsVersion: 0,
  savedVersion: 0,
  homeDraftId: Option.none(),
  settings: defaultSettings,
  isMac: false,
  softKeyboardOpen: false,
  focused: false,
  refocusAfterScratch: false,
  selection: { start: 0, end: 0 },
  triggerMenu: Option.none(),
  dismissedTrigger: Option.none(),
  pathSearch: {
    projectId: Option.none(),
    query: "",
    pending: Option.none(),
    entries: [],
    error: Option.none(),
  },
  skills: Option.none(),
  catalog: Option.none(),
  catalogError: Option.none(),
  branches: Option.none(),
  popover: Option.none(),
  history: Option.none(),
  footer: {
    width: Option.none(),
    layout: { hiddenCount: 0, iconOnlyCount: 0, visible: true },
  },
  notice: Option.none(),
  handledAttachmentEvent: 0,
  handledRequest: 0,
  reportedDraftKey: Option.none(),
  reportedDrafts: Option.none(),
  reconciled: false,
};

export const ComposerRequest = UiSchema.TaggedEnum({
  RestoreTurn: { item: OutboxItem, attachments: Schema.Array(AttachmentRef) },
  RestoreScratchTurn: {
    item: OutboxItem,
    attachments: Schema.Array(AttachmentRef),
  },
  CarryIntoDraft: { threadId: Schema.String, text: Schema.String },
  PickDraftProject: { draftId: Schema.String, projectId: ProjectId },
});

export type ComposerRequest = typeof ComposerRequest.Type;

export const NumberedAttachmentEvent = Schema.Struct({
  seq: Schema.Int,
  event: AttachmentsEvents,
});

export type NumberedAttachmentEvent = typeof NumberedAttachmentEvent.Type;

export const NumberedRequest = Schema.Struct({
  seq: Schema.Int,
  request: ComposerRequest,
});

export type NumberedRequest = typeof NumberedRequest.Type;

export const ComposerProps = Schema.Struct({
  context: ComposerContext,
  attachmentEvents: Schema.Array(NumberedAttachmentEvent),
  requests: Schema.Array(NumberedRequest),
});

export type ComposerProps = typeof ComposerProps.Type;

export const NUMBERED_KEPT = 32;

export const lastSeq = (
  entries: ReadonlyArray<{ readonly seq: number }>
): number => Math.max(0, ...entries.map(({ seq }) => seq));

export const appendAttachmentEvent = (
  events: ReadonlyArray<NumberedAttachmentEvent>,
  event: AttachmentsEvents
): ReadonlyArray<NumberedAttachmentEvent> => [
  ...events.slice(-(NUMBERED_KEPT - 1)),
  { seq: lastSeq(events) + 1, event },
];

export const appendRequest = (
  requests: ReadonlyArray<NumberedRequest>,
  request: ComposerRequest
): ReadonlyArray<NumberedRequest> => [
  ...requests.slice(-(NUMBERED_KEPT - 1)),
  { seq: lastSeq(requests) + 1, request },
];

export const propsFor = (context: ComposerContext): ComposerProps => ({
  context,
  attachmentEvents: [],
  requests: [],
});
