// The composer's state and props. One composer serves every route that takes input: a draft (the
// new-thread hero, at `/` and `/new/<draftId>`), an open thread (docked under its transcript) and,
// while the scratch overlay is shown, the scratch thread (in the overlay, over the page). What it
// needs from the rest of the app arrives in its props (`ComposerProps`): the `ComposerContext` the
// parent derives on every render (`Context.ts`), the attachment component's events and the
// parent's requests, each numbered so the composer handles it once (`Update.ts`, `inform`);
// everything else here is the composer's own.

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

/** What the composer writes into: nothing, the home draft, a named draft, or an open thread. */
export const ComposerTarget = UiSchema.TaggedEnum({
  None: {},
  /** The new-thread hero at `/`; its draft id is minted by the composer. */
  Home: {},
  /** A thread not launched yet, at `/new/<draftId>`. */
  Draft: { draftId: Schema.String },
  Thread: { threadId: ThreadId },
  /**
   * The scratch overlay, while it is shown (U-16): the scratch thread once it exists, else its
   * first message, which launches it in the scratch project without leaving the page. Its draft has
   * a key of its own (`SCRATCH_DRAFT_KEY`), whichever thread it holds.
   */
  Scratch: { threadId: Schema.Option(ThreadId) },
});

export type ComposerTarget = typeof ComposerTarget.Type;

/** What the root tells the composer after every update. */
export const ComposerContext = Schema.Struct({
  target: ComposerTarget,
  /** The connection's epoch and whether its client exists and the shell is live. */
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  live: Schema.Boolean,
  projects: Schema.Array(ProjectShell),
  /** The open thread's shell row, when the target is a thread the shell knows. */
  thread: Schema.Option(ThreadShell),
  /** The open thread's `pi.inbox` document, its queued inputs, when its stream has a snapshot. */
  inbox: Schema.Option(Schema.Json),
  /**
   * The prompts the user sent in the open thread, oldest first, for the arrow-key history. Only
   * these two parts of the thread's view, so a streamed token leaves the composer alone.
   */
  prompts: Schema.Array(
    Schema.Struct({ id: Schema.String, prompt: Schema.String })
  ),
  /** The server's default model and thinking level, from `session.hello`. */
  defaults: Schema.Option(ModelDefaults),
});

export type ComposerContext = typeof ComposerContext.Type;

/** A context with no target, no connection and no data. */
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

/**
 * One draft, saved on this device (plan D28). A thread's draft keeps only its text and
 * attachments; the launch settings matter only before a thread exists.
 */
export const Draft = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(AttachmentId),
  /** A model the user picked for this draft; none follows the project's or the server's default. */
  model: Schema.Option(ModelRef),
  thinking: Schema.Option(ThinkingLevel),
  runtimeMode: RuntimeMode,
  projectId: Schema.Option(ProjectId),
  envMode: EnvMode,
  baseBranch: Schema.Option(Schema.String),
});

export type Draft = typeof Draft.Type;

/** A draft with nothing in it. */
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

/** The composer's settings on this device. */
export const ComposerSettings = Schema.Struct({
  sendShortcut: SendShortcut,
  followUpBehavior: FollowUpBehavior,
  /** Model keys (`modelPickerModelKey`) the user starred. */
  favoriteModels: Schema.Array(Schema.String),
});

export type ComposerSettings = typeof ComposerSettings.Type;

/** t3code's defaults: Enter sends, a send during a run queues. */
export const defaultSettings: ComposerSettings = {
  sendShortcut: "enter",
  followUpBehavior: "queue",
  favoriteModels: [],
};

/** A popover the footer, the hero or the context strip has open. At most one is open. */
export const Popover = UiSchema.TaggedEnum({
  ModelPicker: {
    query: Schema.String,
    highlighted: Schema.Option(Schema.String),
    /** The provider rail's choice ("favorites" or a provider); none follows the current model. */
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

/** The `/`, `@` or `$` menu under the caret. */
export const TriggerMenu = Schema.Struct({
  trigger: ComposerTrigger,
  /** The item the user moved to, and the query it was picked under. */
  highlighted: Schema.Option(Schema.String),
  highlightedKey: Schema.Option(Schema.String),
});

export type TriggerMenu = typeof TriggerMenu.Type;

/** The `@` search's last request and answer. */
export const PathSearch = Schema.Struct({
  projectId: Schema.Option(ProjectId),
  /** The query the results answer. */
  query: Schema.String,
  /** The query waiting for its debounce or its answer. */
  pending: Schema.Option(Schema.String),
  entries: Schema.Array(SearchEntry),
  /** Why the search for `query` failed; the menu shows it instead of a spinner (T14). */
  error: Schema.Option(Schema.String),
});

export type PathSearch = typeof PathSearch.Type;

/** A selection in the editor, in UTF-16 offsets. */
export const Selection = Schema.Struct({ start: Schema.Int, end: Schema.Int });

export type Selection = typeof Selection.Type;

/** The footer's measured state. */
export const FooterState = Schema.Struct({
  /** The composer's own width, once measured. */
  width: Schema.Option(Schema.Finite),
  layout: ControlsLayout,
});

export type FooterState = typeof FooterState.Type;

/**
 * A note for the user and the draft it is about (`thread:<id>` or `draft:<id>`); it shows only on
 * that draft. None for a note about no one draft, shown wherever it was set.
 */
export const ComposerNotice = Schema.Struct({
  draftKey: Schema.Option(Schema.String),
  text: Schema.String,
});

export type ComposerNotice = typeof ComposerNotice.Type;

/** The composer's Model. */
export const Model = Schema.Struct({
  context: ComposerContext,
  /** Every draft on this device, by `draftKey`. */
  drafts: Schema.Record(Schema.String, Draft),
  draftsLoaded: Schema.Boolean,
  /** The drafts as this tab last read or wrote them in storage; a save writes what changed since. */
  storedDrafts: Schema.Record(Schema.String, Draft),
  /** When this tab last read the drafts in storage; none before the first read answers. */
  storedDraftsRead: Schema.Option(LastRead),
  /**
   * Drafts sent and emptied whose turn the outbox does not hold yet (its ids are being minted, or a
   * launch's scratch project made), by draft key. They are saved in place of the emptied draft until
   * then, so a page that dies in between keeps the words.
   */
  sending: Schema.Record(Schema.String, Draft),
  /** Bumped on every draft change; the saver writes when it is ahead of `savedVersion`. */
  draftsVersion: Schema.Int,
  savedVersion: Schema.Int,
  /** The draft id behind the home hero, minted on first need. */
  homeDraftId: Schema.Option(Schema.String),
  settings: ComposerSettings,
  isMac: Schema.Boolean,
  softKeyboardOpen: Schema.Boolean,
  focused: Schema.Boolean,
  /**
   * The page's editor held the keyboard when the scratch overlay took it, so the keyboard goes back
   * to it when the overlay closes (the editor leaves the page meanwhile, so the overlay cannot).
   */
  refocusAfterScratch: Schema.Boolean,
  selection: Selection,
  triggerMenu: Schema.Option(TriggerMenu),
  /** A trigger the user dismissed with Escape stays closed until the caret leaves it. */
  dismissedTrigger: Schema.Option(Schema.String),
  pathSearch: PathSearch,
  skills: Schema.Option(
    Schema.Struct({ projectId: ProjectId, list: Schema.Array(SkillSummary) })
  ),
  catalog: Schema.Option(ModelCatalog),
  /** Why the models could not be loaded, shown in the picker. */
  catalogError: Schema.Option(Schema.String),
  branches: Schema.Option(
    Schema.Struct({ projectId: ProjectId, result: BranchesResult })
  ),
  popover: Schema.Option(Popover),
  history: Schema.Option(ComposerPromptHistoryPosition),
  footer: FooterState,
  /** Why the last send did not go, or another note for the user, with the draft it is about. */
  notice: Schema.Option(ComposerNotice),
  /** The newest attachment event and parent request handled, by their `seq`. */
  handledAttachmentEvent: Schema.Int,
  handledRequest: Schema.Int,
  /** The draft key the parent was last told of (`ChangedDraftKey`). */
  reportedDraftKey: Schema.Option(Schema.String),
  /** The drafts as the parent was last told of them (`ReportedDrafts`); none before the first. */
  reportedDrafts: Schema.Option(
    Schema.Struct({
      projectId: Schema.Option(ProjectId),
      retryDraftIds: Schema.Array(Schema.String),
    })
  ),
  /**
   * True once the drafts lost the attachment ids their tray holds no ready item for, which runs
   * once, when both the drafts and the attachments have loaded (`reconcileAttachments`).
   */
  reconciled: Schema.Boolean,
});

export type Model = typeof Model.Type;

/** The composer before anything is known. */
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

/**
 * What the parent asks of the composer, besides its context: a refused turn or a failed launch to
 * put back (in its thread's draft, or the scratch overlay's), words typed on a request card that
 * closed to carry into a thread's draft, or a project for a draft (the shell's rail).
 */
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

/** An attachment component's event the parent passes on, numbered by the parent from 1. */
export const NumberedAttachmentEvent = Schema.Struct({
  seq: Schema.Int,
  event: AttachmentsEvents,
});

export type NumberedAttachmentEvent = typeof NumberedAttachmentEvent.Type;

/** A request of the parent's, numbered by the parent from 1. */
export const NumberedRequest = Schema.Struct({
  seq: Schema.Int,
  request: ComposerRequest,
});

export type NumberedRequest = typeof NumberedRequest.Type;

/**
 * The composer's props. Its target (`context.target`) picks what it draws: the hero for `Home` and
 * `Draft`, the docked lane for `Thread`, the scratch overlay's lane for `Scratch`, nothing for
 * `None`. `attachmentEvents` and `requests` are the parent's newest, oldest first; the composer
 * handles each one whose `seq` is above the last it handled (`appendNumbered`).
 */
export const ComposerProps = Schema.Struct({
  context: ComposerContext,
  attachmentEvents: Schema.Array(NumberedAttachmentEvent),
  requests: Schema.Array(NumberedRequest),
});

export type ComposerProps = typeof ComposerProps.Type;

/** How many numbered entries the parent keeps: more than one render's worth. */
export const NUMBERED_KEPT = 32;

/** The newest `seq` in `entries`, or 0 for none. */
export const lastSeq = (
  entries: ReadonlyArray<{ readonly seq: number }>
): number => Math.max(0, ...entries.map(({ seq }) => seq));

/** `events` with `event` appended under the next `seq`, keeping the newest `NUMBERED_KEPT`. */
export const appendAttachmentEvent = (
  events: ReadonlyArray<NumberedAttachmentEvent>,
  event: AttachmentsEvents
): ReadonlyArray<NumberedAttachmentEvent> => [
  ...events.slice(-(NUMBERED_KEPT - 1)),
  { seq: lastSeq(events) + 1, event },
];

/** `requests` with `request` appended under the next `seq`, keeping the newest `NUMBERED_KEPT`. */
export const appendRequest = (
  requests: ReadonlyArray<NumberedRequest>,
  request: ComposerRequest
): ReadonlyArray<NumberedRequest> => [
  ...requests.slice(-(NUMBERED_KEPT - 1)),
  { seq: lastSeq(requests) + 1, request },
];

/** The props for `context` with no attachment events and no requests. */
export const propsFor = (context: ComposerContext): ComposerProps => ({
  context,
  attachmentEvents: [],
  requests: [],
});
