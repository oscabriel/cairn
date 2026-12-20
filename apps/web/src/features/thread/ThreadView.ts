import type {
  CapturedCheckpoint,
  CheckpointTurn,
} from "@cairn/domain/aggregates/Checkpoint";
import { couldNotStart } from "@cairn/domain/aggregates/Thread";
import type {
  ThreadRecord,
  ConversationEntryId,
} from "@cairn/domain/aggregates/Thread";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  HtmlRenderRef,
} from "@cairn/domain/HtmlRender";
import {
  ApprovalId,
  AttachmentId,
  BRAIN_KEY,
  BrainId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  AttachmentRef,
  ModelSpec,
  localWorkspaceOf,
  threadFolderOf,
  Title,
} from "@cairn/domain/Types";
import type { CheckpointLine } from "@cairn/domain/views/ChangedFilesView";
import type { Machines } from "@cairn/domain/views/MachinesView";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import {
  DateTime,
  Duration,
  Effect,
  Function,
  Match,
  Option,
  Result,
  Schema,
  Stream,
} from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import {
  FollowUpBehaviour,
  SendShortcut,
  TimestampFormat,
  ToolVisibility,
} from "../../domain/ClientSettings.ts";
import {
  PutInComposer,
  quoteInsert,
  replyQuote,
  threadComposerScope,
} from "../../domain/ComposerInbox.ts";
import { Draft } from "../../domain/DraftStore.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { brainClockTicks } from "../../queries/BrainClock.ts";
import {
  DownloadAttachment,
  LoadEarlierTranscript,
  LoadTranscriptThrough,
  ThreadFindQuery,
} from "../../queries/BrainCommands.ts";
import type { ThreadFindMatch } from "../../queries/BrainHttp.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { CarryDraft, CopyText, MintId } from "../../queries/ClientCommands.ts";
import { PageOutcome } from "../../queries/TranscriptPaging.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import { hasEarlier } from "../../queries/TranscriptState.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type { TranscriptItem } from "../../queries/TranscriptWire.ts";
import {
  fitsViewport,
  placeShowing,
  rowsInView,
} from "../../timeline/list/Layout.ts";
import { Message as ListMessage } from "../../timeline/list/Message.ts";
import {
  isFollowingEnd,
  Model as ListModel,
  init as listInit,
  Place,
  samePlace,
} from "../../timeline/list/Model.ts";
import {
  scrollToEnd,
  moveTo,
  scrollToRow,
  update as listUpdate,
} from "../../timeline/list/Update.ts";
import { measuredList } from "../../timeline/list/View.ts";
import {
  callFailureText,
  commandFailureText,
  describeThreadState,
  modesOffered,
  threadStandingOf,
  titleOr,
} from "../Describe.ts";
import { stopAskedThere } from "../HandStanding.ts";
import {
  machinesOf,
  onPlace,
  placeOfWorkspace,
  placesOfThreads,
} from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { resolveFallbackModel } from "../models/ModelResolution.ts";
import { LoadAttachmentImage } from "./AttachmentImage.ts";
import {
  changedFilesCard,
  changedFilesFrame,
  checkpointsOf,
} from "./changes/ChangedFilesCard.ts";
import { ComposerNoDeps, ComposerTarget, OutboxState } from "./Composer.ts";
import {
  COARSE_POINTER,
  openingFocus,
  pasteAtEnd,
  strayPastes,
  takesOpeningFocus,
} from "./ComposerFocus.ts";
import {
  DownloadFolderFile,
  folderDownloadFailureText,
} from "./DownloadFolderFile.ts";
import {
  canRewindThread,
  carriedPromptOf,
  forkEntryOf,
  Rewind,
  REWIND_WHILE_WORKING,
  rewindSheet,
} from "./EditFromHere.ts";
import { FileTarget } from "./FileLinks.ts";
import { FindRequest, findRequestsOf } from "./FindRequests.ts";
import { goalChipOf } from "./GoalPanel.ts";
import {
  askedHistory,
  HistoryLoad,
  historyLoadInit,
  loadedHistory,
  scrolledHistory,
  settledHistory,
} from "./HistoryAutoLoad.ts";
import type { HistoryStep } from "./HistoryAutoLoad.ts";
import { htmlRenderDialogView, HtmlRenderView } from "./HtmlRenderDialog.ts";
import { htmlRenderFrame } from "./HtmlRenderFrame.ts";
import type { FrameImage } from "./HtmlRenderFrame.ts";
import {
  FIT_ZOOM,
  Lightbox,
  LightboxImage,
  lightboxView,
  steppedIndex,
} from "./ImageLightbox.ts";
import {
  FocusLinkedRequest,
  hasLanding,
  linkedRequestStrip,
  linkedStateOf,
  linkShownIn,
  NARROW_VIEWPORT,
  OpenedLinkKey,
  otherRequestsOf,
  REQUEST_STRIP_SLOT,
  RequestLander,
} from "./LinkedRequest.ts";
import type { OpenedLink, ShownLink } from "./LinkedRequest.ts";
import { folderImageFrame, folderImageView } from "./MarkdownImage.ts";
import { anchorSend, framedList } from "./NewTurnAnchor.ts";
import { openBesideRequest } from "./OpenBeside.ts";
import { PanelRequest, PanelTab, RequestPanel } from "./PanelRequests.ts";
import type { PanelKeys } from "./PanelRequests.ts";
import { planImplement } from "./PlanImplement.ts";
import {
  keptOutbox,
  QueuePanelNoDeps,
  queuePanelRows,
  queuesSends,
  transcriptOutbox,
} from "./QueuePanel.ts";
import {
  ReadAloudBarNoDeps,
  ReadRowAloud,
  speechAvailable,
} from "./ReadAloud.ts";
import { ReadOnlyBarNoDeps } from "./ReadOnlyBar.ts";
import { RunAnnouncerNoDeps } from "./RunAnnouncer.ts";
import { RunBannerNoDeps } from "./RunBanner.ts";
import { markdownCopies } from "./SelectionMarkdown.ts";
import { SelectionToolbarNoDeps } from "./SelectionToolbar.ts";
import { SidePanelNoDeps } from "./SidePanel.ts";
import { TerminalDrawerNoDeps } from "./terminal/TerminalDrawer.ts";
import {
  RequestTerminal,
  TerminalRequest,
} from "./terminal/TerminalRequests.ts";
import { canDeleteThread } from "./ThreadDelete.ts";
import { detailOf, threadOf, usesHand } from "./ThreadDetailResult.ts";
import {
  earlierMatchesOf,
  findBar,
  FindJump,
  findStepOf,
  jumpIndexOf,
  shownFindIndex,
} from "./ThreadFindBar.ts";
import {
  canArchiveThread,
  HeaderAction,
  markThreadUnread,
  pickedVisibility,
  regenerateThreadTitle,
  saveToolVisibility,
  showsChanges,
  threadHeader,
} from "./ThreadHeader.ts";
import type { ThreadLinkTarget } from "./ThreadLinks.ts";
import {
  recallThread,
  RememberedThread,
  rememberedOf,
  rememberThread,
  restoredFrom,
  restoredList,
} from "./ThreadMemory.ts";
import {
  requestCard,
  requestCardPlaceholder,
  descendantAsksOf,
  ThreadRequestsNoDeps,
} from "./ThreadRequests.ts";
import { ThreadVisitsNoDeps } from "./ThreadVisits.ts";
import { timelineMinimap } from "./TimelineMinimap.ts";
import { LoadTranscriptImage } from "./TranscriptImage.ts";
import {
  entryMatches,
  findMatches,
  makeRowsMemo,
  OutboxEntry,
  parseTranscriptItems,
  unsentOutbox,
  userPromptsOf,
  userTurnsOf,
  withChangedFiles,
  withVisitLine,
} from "./TranscriptModel.ts";
import type {
  DeriveContext,
  FindMatch,
  RowsMemo,
  RunPhase,
  SubagentChild,
  TimelineRow,
} from "./TranscriptModel.ts";
import {
  isThreadMissing,
  transcriptOpening,
  transcriptUnopened,
} from "./TranscriptOpening.ts";
import type { ImageRef, ParsedEntry } from "./TranscriptParse.ts";
import {
  attachmentPreviewButton,
  estimatedRowHeight,
  rowRevision,
  rowSlots,
  timelineRowView,
} from "./TranscriptView.ts";
import type { RewindActions, RowContext } from "./TranscriptView.ts";

export const ThreadPanel = Schema.Literals(["none", "work", "goal"]);

export type ThreadPanel = typeof ThreadPanel.Type;

const ImageAt = Schema.Struct({ entryId: Schema.Finite, index: Schema.Finite });

export const ThreadViewMessage = UiSchema.TaggedEnum({
  GotList: { message: ListMessage },
  Restored: { remembered: Schema.Option(RememberedThread) },
  PastedOutside: {
    text: Schema.String,
    file: Schema.Option(Schema.instanceOf(File)),
  },
  FailedVisibility: { reason: Schema.String },
  ClickedLoadEarlier: {},
  LoadedEarlier: { outcome: PageOutcome },
  LoadedThrough: { outcome: PageOutcome },
  AskedRefresh: {},
  CancelledRefresh: {},
  ConfirmedRefresh: {},
  MintedRefresh: {
    threadId: Schema.String,
    fallback: Schema.Option(ModelSpec),
    rewind: Schema.Option(Rewind),
  },
  Refreshed: { threadId: ThreadId, carry: Schema.Option(Draft) },
  CarriedPrompt: { threadId: ThreadId },
  AskedRewind: { rewind: Rewind },
  CancelledRewind: {},
  ConfirmedRewind: {},
  FailedRefresh: { reason: Schema.String },
  ClickedPanel: { panel: ThreadPanel },
  ToggledSidePanel: {},
  OpenedFile: { target: FileTarget },
  OpenedBeside: { threadId: ThreadId, title: Schema.String },
  ClickedDetails: {},
  ChangedSidePanel: {
    panel: ThreadPanel,
    maximised: Schema.Boolean,
    open: Schema.Boolean,
    terminal: Schema.Boolean,
  },
  FailedSidePanel: { reason: Schema.String },
  OpenedThread: { threadId: ThreadId },
  OpenedRequest: { threadId: ThreadId, approvalId: ApprovalId },
  ReachedLinkedRequest: {
    approvalId: ApprovalId,
    landing: Schema.String,
  },
  ChangedNarrow: { narrow: Schema.Boolean },
  LeftMissingThread: {},
  OpenedUnseen: { lastVisitMs: Schema.Finite },
  FailedMarkUnread: { reason: Schema.String },
  Ticked: { nowMs: Schema.Finite },
  ToggledTurn: { key: Schema.String },
  ToggledGroup: { key: Schema.String },
  ToggledItem: { key: Schema.String },
  ToggledMessage: { key: Schema.String },
  ToggledWrap: { key: Schema.String },
  ClickedCopy: { key: Schema.String, text: Schema.String },
  ClickedReply: { text: Schema.String },
  ClickedReadAloud: { key: Schema.String },
  RanInTerminal: { command: Schema.String },
  Copied: { key: Schema.String },
  ClearedCopy: { key: Schema.String },
  OpenedImages: { images: Schema.Array(ImageAt), index: Schema.Finite },
  OpenedUrlImage: { url: Schema.String, alt: Schema.String },
  SteppedLightbox: { step: Schema.Finite },
  ZoomedLightbox: { zoom: Schema.Finite },
  ClosedLightbox: {},
  OpenedHtmlRender: { render: HtmlRenderRef },
  ZoomedHtmlRender: { zoom: Schema.Finite },
  ClosedHtmlRender: {},
  OpenedFind: {},
  RequestedFind: { request: FindRequest },
  ChangedFind: { query: Schema.String },
  SteppedFind: { step: Schema.Finite },
  ClosedFind: {},
  ChangedMenu: { open: Schema.Boolean },
  PickedMenu: { value: Schema.String },
  ClosedArchive: {},
  ClosedDelete: {},
  ClosedTools: {},
  StartedRename: {},
  ChangedRename: { title: Schema.String },
  SubmittedRename: {},
  CancelledRename: {},
  Renamed: {},
  FailedRename: { reason: Schema.String },
  ClickedScrollToEnd: {},
  JumpedTo: { key: Schema.String },
  PressedEscape: {},
  TypedToFocus: { key: Schema.String },
  SettledLastRequest: {},
  GotOutbox: {
    requestId: Schema.String,
    text: Schema.String,
    attachments: Schema.Array(AttachmentRef),
    steer: Schema.Boolean,
    state: OutboxState,
  },
  WithdrewQueued: { requestIds: Schema.Array(Schema.String) },
  ClickedAttachment: { attachmentId: AttachmentId },
  FailedDownload: { reason: Schema.String },
  ClickedDownloadFile: { path: Schema.String },
  Ignored: {},
});

export type ThreadViewMessage = typeof ThreadViewMessage.Type;

export const ThreadViewEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  OpenedRequest: { threadId: ThreadId, approvalId: ApprovalId },
  LeftMissingThread: {},
  ToggledPanel: { panel: ThreadPanel },
  Replaced: { threadId: ThreadId },
});

export const KeyboardScope = Schema.Literals(["page", "overlay", "panel"]);

export type KeyboardScope = typeof KeyboardScope.Type;

export const ThreadViewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  sendShortcut: SendShortcut,
  followUp: FollowUpBehaviour,
  timestampFormat: TimestampFormat,
  toolVisibility: ToolVisibility,
  panel: ThreadPanel,
  keyboardScope: KeyboardScope,
  overlayActive: Schema.Boolean,
  isProjectThread: Schema.Boolean,
  projectRoot: Schema.Option(Schema.String),
});

export type ThreadViewProps = typeof ThreadViewProps.Type;

const Keys = Schema.Array(Schema.String);

export const ThreadViewModel = Schema.Struct({
  list: ListModel,
  confirmingRefresh: Schema.Boolean,
  rewinding: Schema.Option(Rewind),
  error: Schema.Option(Schema.String),
  nowMs: Schema.Finite,
  recalled: Schema.Boolean,
  pendingPlace: Schema.Option(Place),
  expandedTurns: Keys,
  expandedGroups: Keys,
  expandedItems: Keys,
  expandedMessages: Keys,
  wrapped: Keys,
  copied: Schema.Option(Schema.String),
  lightbox: Schema.Option(Lightbox),
  htmlRender: Schema.Option(HtmlRenderView),
  findOpen: Schema.Boolean,
  findQuery: Schema.String,
  findIndex: Schema.Finite,
  findFocus: Schema.Finite,
  outbox: Schema.Array(OutboxEntry),
  menuOpen: Schema.Boolean,
  confirmingArchive: Schema.Boolean,
  confirmingDelete: Schema.Boolean,
  toolsOpen: Schema.Boolean,
  renaming: Schema.Option(Schema.String),
  findJump: Schema.Option(FindJump),
  history: HistoryLoad,
  panelShown: ThreadPanel,
  panelMaximised: Schema.Boolean,
  panelOpen: Schema.Boolean,
  panelTerminal: Schema.Boolean,
  lastVisitMs: Schema.Option(Schema.Finite),
  landed: Schema.Option(Schema.String),
  heldOn: Schema.Option(ApprovalId),
  narrow: Schema.Option(Schema.Boolean),
});

export type ThreadViewModel = typeof ThreadViewModel.Type;

export const COPIED_FOR = Duration.millis(1500);

export const FIND_DEBOUNCE = Duration.millis(100);

export const THREAD_PLACEHOLDER =
  "Write to this thread. @ files, $ skills, / commands";

export const HAND_THREAD_PLACEHOLDER = "Write to this thread. / commands";

export const TICK_WORKING = Duration.seconds(1);

export const TICK_IDLE = Duration.seconds(30);

export const threadViewSelector = (threadId: string): string =>
  `[data-slot="thread-view"][data-thread="${threadId}"]`;

export const composerSelector = (threadId: string): string =>
  `${threadViewSelector(threadId)} textarea[aria-label="Message"]`;

export const linkedStripSelector = (threadId: string): string =>
  `${threadViewSelector(threadId)} [data-slot="${REQUEST_STRIP_SLOT}"]`;

const transcriptOf = (
  result: AsyncResult.AsyncResult<TranscriptState, unknown>
): Option.Option<TranscriptState> =>
  AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none();

const ThreadViewDef = Html.component({
  name: "ThreadView",
  props: ThreadViewProps,
  model: ThreadViewModel,
  message: ThreadViewMessage,
  events: ThreadViewEvents,
  reads: { openedLink: { owner: OpenedLinkKey, optional: true } },
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    goal: {
      query: CairnUi.GoalPanelView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
    machines: {
      query: CairnUi.MachinesView,
      args: ({ queries }) =>
        usesHand(detailOf(queries.detail)) ? { key: BRAIN_KEY } : undefined,
    },
    checkpoints: {
      query: CairnUi.ChangedFilesView,
      args: ({ props, queries }) =>
        Option.isSome(
          shownFolderOf(threadOf(queries.detail), props.projectRoot)
        )
          ? { key: props.threadId }
          : undefined,
    },
    find: {
      query: ThreadFindQuery,
      args: ({ model, props, queries }) =>
        model.findOpen &&
        model.findQuery.trim() !== "" &&
        Option.exists(transcriptOf(queries.transcript), hasEarlier)
          ? {
              brainId: props.brainId,
              threadId: props.threadId,
              text: model.findQuery.trim(),
            }
          : undefined,
      debounce: FIND_DEBOUNCE,
    },
    settings: {
      query: CairnUi.SettingsView,
      args: ({ model }) =>
        model.confirmingRefresh || Option.isSome(model.rewinding)
          ? { key: BRAIN_KEY }
          : undefined,
    },
  },
});

export const ClearCopiedLater = Command.make(
  "ClearCopiedLater",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.sleep(COPIED_FOR).pipe(
      Effect.as(ThreadViewMessage.ClearedCopy({ key }))
    )
);

export const PasteIntoComposer = Command.make(
  "PasteIntoComposer",
  { args: { text: Schema.String, threadId: Schema.String } },
  ({ text, threadId }) =>
    Effect.sync(() => {
      pasteAtEnd(composerSelector(threadId), text);

      return ThreadViewMessage.Ignored();
    })
);

const FocusComposer = Command.make(
  "FocusComposer",
  { args: { key: Schema.String, threadId: Schema.String } },
  ({ key, threadId }) =>
    Effect.sync(() => {
      const field = document.querySelector<HTMLTextAreaElement>(
        composerSelector(threadId)
      );

      if (field !== null) {
        field.focus();
        field.setRangeText(
          key,
          field.selectionStart,
          field.selectionEnd,
          "end"
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }

      return ThreadViewMessage.Ignored();
    })
);

export const ReturnToComposer = Command.make(
  "ReturnToComposer",
  { args: { threadId: Schema.String } },
  ({ threadId }) =>
    Effect.sync(() => {
      const coarse = globalThis.matchMedia(COARSE_POINTER).matches;

      if (takesOpeningFocus(document.activeElement, coarse)) {
        document
          .querySelector<HTMLTextAreaElement>(composerSelector(threadId))
          ?.focus({ preventScroll: true });
      }

      return ThreadViewMessage.Ignored();
    })
);

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const threadLinkTargetOf = (
  sidebar: Option.Option<ShellSidebar>,
  threadId: ThreadId
): Option.Option<ThreadLinkTarget> =>
  Option.flatMap(sidebar, (shown) =>
    Option.map(
      Option.fromUndefinedOr(
        shown.threads.find((thread) => thread.threadId === threadId)
      ),
      (thread) => ({
        title: thread.title,
        projectTitle: Option.map(
          Option.fromUndefinedOr(
            shown.projects.find(
              (project) => project.projectId === thread.projectId
            )
          ),
          (project) => project.title
        ),
      })
    )
  );

interface Parsed {
  readonly entries: ReadonlyArray<ParsedEntry>;
  readonly collapsed: RowsMemo;
  readonly expanded: RowsMemo;
}

const parsedCache = new WeakMap<ReadonlyArray<TranscriptItem>, Parsed>();

const parsedRecordOf = (items: ReadonlyArray<TranscriptItem>): Parsed => {
  const held = parsedCache.get(items);

  if (held !== undefined) {
    return held;
  }

  const parsed: Parsed = {
    entries: parseTranscriptItems(items),
    collapsed: makeRowsMemo(),
    expanded: makeRowsMemo(),
  };

  parsedCache.set(items, parsed);

  return parsed;
};

const parsedOf = (
  items: ReadonlyArray<TranscriptItem>
): ReadonlyArray<ParsedEntry> => parsedRecordOf(items).entries;

const shownLink = (
  props: ThreadViewProps,
  link: OpenedLink | undefined
): Option.Option<ShownLink> =>
  props.keyboardScope === "page"
    ? linkShownIn(link, props.brainId, props.threadId)
    : Option.none();

const PHASE: Readonly<Record<ThreadRecord["run"]["activity"], RunPhase>> = {
  preparing: "preparing",
  idle: "idle",
  working: "working",
  failed: "failed",
  stopped: "stopped",
};

const isWorking = (thread: Option.Option<ThreadRecord>): boolean =>
  Option.exists(
    thread,
    (shown) =>
      shown.run.activity === "working" || shown.run.activity === "preparing"
  );

const childrenOf = (detail: ThreadDetail): ReadonlyArray<SubagentChild> =>
  detail.children.map((child) => {
    const state = describeThreadState({
      standing: threadStandingOf(child.threadId, child.thread),
      activity: child.thread.run.activity,
      failure: child.thread.run.errorClass,
      couldNotStart: couldNotStart(child.threadId, child.thread.run),
      requestKinds: detail.descendantRequests
        .filter(
          (line) =>
            line.approval.threadId === child.threadId &&
            line.approval.status === "pending" &&
            line.approval.route === "user"
        )
        .map((line) => line.approval.kind),
      liveChildren: 0,
      unseen: false,
      isSubagent: true,
    });

    return {
      threadId: child.threadId,
      title: titleOr(child.thread.title, "Subagent"),
      word: state.word,
      tone: state.tone,
      spawnedAtMs: Option.some(
        DateTime.toEpochMillis(child.thread.requestedAt)
      ),
    };
  });

interface Derived {
  readonly entries: ReadonlyArray<ParsedEntry>;
  readonly rows: ReadonlyArray<TimelineRow>;
}

const phaseOf = (detail: Option.Option<ThreadDetail>): RunPhase =>
  Option.match(
    Option.flatMap(detail, ({ thread: state }) =>
      state._tag === "Thread" ? Option.some(state) : Option.none()
    ),
    {
      onNone: () => "other",
      onSome: (shown) => PHASE[shown.run.activity],
    }
  );

export const shownVisibility = (
  saved: ToolVisibility,
  findOpen: boolean
): ToolVisibility => (findOpen && saved === "zen" ? "hideAll" : saved);

const deriveContext = (
  detail: Option.Option<ThreadDetail>,
  transcript: TranscriptState,
  model: ThreadViewModel,
  visibility: ToolVisibility,
  expandAll: boolean
): DeriveContext => {
  const thread = Option.flatMap(detail, ({ thread: state }) =>
    state._tag === "Thread" ? Option.some(state) : Option.none()
  );
  const phase = phaseOf(detail);

  return {
    phase,
    stopping: Option.exists(thread, ({ run }) => stopAskedThere(run)),
    runStartedAtMs: Option.flatMap(thread, (shown) =>
      Option.map(shown.run.startedAt, DateTime.toEpochMillis)
    ),
    live: transcript.live,
    approvals: Option.match(detail, {
      onNone: (): ReadonlyArray<ApprovalLine> => [],
      onSome: (state) => state.approvals,
    }),
    children: Option.match(detail, {
      onNone: (): ReadonlyArray<SubagentChild> => [],
      onSome: childrenOf,
    }),
    visibility,
    expandedTurns: new Set(model.expandedTurns),
    expandedGroups: new Set(model.expandedGroups),
    expandAll,
    outbox: transcriptOutbox(model.outbox, transcript, phase),
  };
};

const derive = (
  detail: Option.Option<ThreadDetail>,
  transcript: TranscriptState,
  model: ThreadViewModel,
  visibility: ToolVisibility,
  expandAll: boolean
): Derived => {
  const parsed = parsedRecordOf(transcript.items);
  const memo = expandAll ? parsed.expanded : parsed.collapsed;

  return {
    entries: parsed.entries,
    rows: withVisitLine(
      memo.rows(
        parsed.entries,
        deriveContext(detail, transcript, model, visibility, expandAll),
        [
          transcript.live,
          detail,
          visibility,
          model.expandedTurns,
          model.expandedGroups,
          model.outbox,
          transcript.queue,
          transcript.departed,
        ]
      ),
      model.lastVisitMs
    ),
  };
};

const loadedMatches = (
  state: TranscriptState,
  rows: ReadonlyArray<TimelineRow>,
  query: string
): ReadonlyArray<FindMatch> =>
  hasEarlier(state) ? entryMatches(rows, query) : findMatches(rows, query);

const matchesFor = (
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>,
  model: ThreadViewModel,
  saved: ToolVisibility,
  query: string
): ReadonlyArray<FindMatch> =>
  Option.match(transcript, {
    onNone: () => [],
    onSome: (state) =>
      loadedMatches(
        state,
        derive(detail, state, model, shownVisibility(saved, true), true).rows,
        query
      ),
  });

const toggled = (
  keys: ReadonlyArray<string>,
  key: string
): ReadonlyArray<string> =>
  keys.includes(key) ? keys.filter((held) => held !== key) : [...keys, key];

const including = (
  keys: ReadonlyArray<string>,
  key: Option.Option<string>
): ReadonlyArray<string> =>
  Option.match(key, {
    onNone: () => keys,
    onSome: (held) => (keys.includes(held) ? keys : [...keys, held]),
  });

const revealed = (
  model: ThreadViewModel,
  match: FindMatch | undefined,
  index: number
): ThreadViewModel =>
  match === undefined
    ? { ...model, findIndex: 0 }
    : {
        ...model,
        findIndex: index,
        expandedTurns: including(model.expandedTurns, match.turnKey),
        expandedGroups: including(model.expandedGroups, match.groupKey),
        expandedItems: including(model.expandedItems, match.itemKey),
        expandedMessages: including(model.expandedMessages, match.messageKey),
        list: scrollToRow(model.list, match.rowKey),
        heldOn: Option.none(),
      };

const mintRefresh = (
  settings: AsyncResult.AsyncResult<
    { readonly state: Option.Option<BrainSettings> },
    unknown
  >,
  rewind: Option.Option<Rewind>
) => {
  const fallback = AsyncResult.isSuccess(settings)
    ? Option.flatMap(settings.value.state, resolveFallbackModel)
    : Option.none();

  return MintId.make({ prefix: "thread" }).pipe(
    Command.map((threadId) =>
      ThreadViewMessage.MintedRefresh({ threadId, fallback, rewind })
    )
  );
};

const handleConfirmedRefresh = ThreadViewDef.update("ConfirmedRefresh", ($) =>
  $.evolve({ confirmingRefresh: false, error: Option.none() }).run(
    mintRefresh($.queries.settings, Option.none())
  )
);

const handleConfirmedRewind = ThreadViewDef.update("ConfirmedRewind", ($) =>
  Option.match($.model.rewinding, {
    onNone: () => $.model,
    onSome: (rewind) =>
      isWorking(threadOf($.queries.detail))
        ? $.evolve({
            rewinding: Option.none(),
            error: Option.some(REWIND_WHILE_WORKING),
          })
        : $.evolve({ rewinding: Option.none(), error: Option.none() }).run(
            mintRefresh($.queries.settings, Option.some(rewind))
          ),
  })
);

interface RewindPlan {
  readonly forkFrom: Option.Option<{ readonly entryId: ConversationEntryId }>;
  readonly carry: Option.Option<Draft>;
}

const rewindPlanOf = (
  rewind: Option.Option<Rewind>,
  transcript: Option.Option<TranscriptState>
): Result.Result<RewindPlan, string> =>
  Option.match(rewind, {
    onNone: () =>
      Result.succeed({ forkFrom: Option.none(), carry: Option.none() }),
    onSome: (chosen) =>
      Option.match(transcript, {
        onNone: () => Result.fail("The transcript is not loaded yet."),
        onSome: (state) =>
          Result.map(forkEntryOf(chosen, state), (entryId) => ({
            forkFrom: Option.map(entryId, (at) => ({ entryId: at })),
            carry: carriedPromptOf(chosen, parsedOf(state.items)),
          })),
      }),
  });

const handleMintedRefresh = ThreadViewDef.update(
  "MintedRefresh",
  ($, { threadId, fallback, rewind }) => {
    const thread = threadOf($.queries.detail);

    if (Option.isNone(thread)) {
      return $.evolve({
        error: Option.some("This thread is not loaded yet. Try again."),
      });
    }

    const plan = rewindPlanOf(rewind, transcriptOf($.queries.transcript));

    if (Result.isFailure(plan)) {
      return $.evolve({ error: Option.some(plan.failure) });
    }

    const { carry, forkFrom } = plan.success;
    const current = thread.value;
    const workspace = localWorkspaceOf(current.workspace);

    if (Option.isNone(workspace)) {
      return $.evolve({
        error: Option.some(
          "This thread's agent runs on another machine, so its conversation cannot start over from here."
        ),
      });
    }

    const fresh = ThreadId.make(threadId);
    const model = Option.orElse(current.model, () => fallback);

    return $.run(
      CairnUi.RefreshProjectThread.make({
        input: {
          projectId: current.projectId,
          replaces: $.props.threadId,
          threadId: fresh,
          launch: {
            title: Option.none(),
            model,
            workspace: workspace.value,
            modeCeiling: current.modeCeiling,
            permissions: { mode: current.permissions.mode, allow: [] },
            budget: {
              maxListMicros: current.budget.maxListMicros,
              maxTokens: current.budget.maxTokens,
              warnPercent: current.budget.warnPercent,
            },
          },
          forkFrom,
        },
      }).pipe(
        Command.match({
          onSuccess: () =>
            ThreadViewMessage.Refreshed({ threadId: fresh, carry }),
          onFailure: (failure) =>
            ThreadViewMessage.FailedRefresh({
              reason: commandFailureText(failure),
            }),
        })
      )
    );
  }
);

interface Shown extends Derived {
  readonly transcript: TranscriptState;
}

const shownOf = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>,
  checkpoints: ReadonlyArray<CheckpointLine>
): Option.Option<Shown> =>
  Option.map(transcript, (state) => {
    const { entries, rows } = derive(
      detail,
      state,
      model,
      shownVisibility(props.toolVisibility, model.findOpen),
      false
    );

    return {
      transcript: state,
      entries,
      rows: withChangedFiles(rows, checkpoints),
    };
  });

const placedOnShownRow = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>,
  checkpoints: ReadonlyArray<CheckpointLine>
): ThreadViewModel =>
  Option.match(model.pendingPlace, {
    onNone: () => model,
    onSome: (place) =>
      Option.match(shownOf(props, model, detail, transcript, checkpoints), {
        onNone: () => model,
        onSome: ({ rows }) => ({
          ...model,
          list: restoredList(model.list, place, (key) =>
            rows.some((row) => row.key === key)
          ),
          pendingPlace: Option.none(),
        }),
      }),
  });

const handleRestored = ThreadViewDef.update("Restored", ($, { remembered }) =>
  Option.match(remembered, {
    onNone: () => $.evolve({ recalled: true }),
    onSome: (held) =>
      $.set(
        placedOnShownRow(
          $.props,
          {
            ...restoredFrom($.model, held),
            recalled: true,
            pendingPlace: Option.some(held.place),
          },
          detailOf($.queries.detail),
          transcriptOf($.queries.transcript),
          checkpointsOf($.queries.checkpoints)
        )
      ),
  })
);

const findResultOf = (
  result: AsyncResult.AsyncResult<
    { readonly matches: ReadonlyArray<ThreadFindMatch> },
    unknown
  >
): Option.Option<ReadonlyArray<ThreadFindMatch>> =>
  AsyncResult.isSuccess(result)
    ? Option.some(result.value.matches)
    : Option.none();

const earlierFound = (
  find: AsyncResult.AsyncResult<
    { readonly matches: ReadonlyArray<ThreadFindMatch> },
    unknown
  >,
  transcript: Option.Option<TranscriptState>
): ReadonlyArray<ThreadFindMatch> =>
  Option.match(transcript, {
    onNone: () => [],
    onSome: (state) =>
      earlierMatchesOf(findResultOf(find), state.entriesOffset),
  });

const historyStepOf = (
  model: ThreadViewModel,
  message: ListMessage,
  canLoad: boolean
): HistoryStep => {
  if (message._tag === "Scrolled") {
    return scrolledHistory(model.history, message, canLoad);
  }

  return message._tag === "SettledScroll"
    ? settledHistory(
        model.history,
        model.list.scrollTop,
        model.list.viewportHeight,
        canLoad
      )
    : { load: model.history, requestPage: false };
};

const entryIdOfRow = (row: TimelineRow): Option.Option<number> => {
  if (row._tag === "User" || row._tag === "Assistant") {
    return Option.some(row.entryId);
  }

  const keyed = /^entry:(?<entryId>\d+)$/u.exec(row.key)?.groups?.entryId;

  return keyed === undefined ? Option.none() : Option.some(Number(keyed));
};

const landedFindJump = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>
): ThreadViewModel =>
  Option.match(model.findJump, {
    onNone: () => model,
    onSome: (jump) => {
      if (
        !Option.exists(
          transcript,
          (state) => state.entriesOffset <= jump.offset
        )
      ) {
        return model;
      }

      const rows = Option.match(transcript, {
        onNone: (): ReadonlyArray<TimelineRow> => [],
        onSome: (state) =>
          derive(
            detail,
            state,
            model,
            shownVisibility(props.toolVisibility, true),
            true
          ).rows,
      });
      const byKey = new Map(rows.map((row) => [row.key, row]));
      const matches = Option.match(transcript, {
        onNone: () => [],
        onSome: (state) => loadedMatches(state, rows, model.findQuery),
      });
      const index = jumpIndexOf(
        matches.map((match) =>
          Option.flatMap(
            Option.fromUndefinedOr(byKey.get(match.rowKey)),
            entryIdOfRow
          )
        ),
        jump
      );

      return revealed(
        { ...model, findJump: Option.none() },
        matches[index],
        index
      );
    },
  });

const requestRowKey = (approvalId: ApprovalId): string =>
  `approval:${approvalId}`;

const movesAway = (
  message: ListMessage,
  before: ListModel,
  after: ListModel
): boolean =>
  message._tag === "Scrolled" &&
  message.byUser &&
  !samePlace(before.place, after.place);

const reflows = (message: ListMessage, list: ListModel): boolean =>
  message._tag === "InvalidatedHeights" ||
  (message._tag === "Resized" && message.width !== list.width);

const heldOnRequest = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>,
  checkpoints: ReadonlyArray<CheckpointLine>,
  reflowed: boolean
): ThreadViewModel => {
  const held = Option.gen(function* () {
    const key = requestRowKey(yield* model.heldOn);
    const { rows } = yield* shownOf(
      props,
      model,
      detail,
      transcript,
      checkpoints
    );

    return yield* placeShowing(
      model.list,
      rows.map((row) => row.key),
      key
    );
  });

  return Option.match(held, {
    onNone: () => model,
    onSome: (place) =>
      !reflowed && samePlace(place, model.list.place)
        ? model
        : { ...model, list: moveTo(model.list, place) },
  });
};

const handleGotList = ThreadViewDef.update("GotList", ($, { message }) => {
  const placed = placedOnShownRow(
    $.props,
    $.model,
    detailOf($.queries.detail),
    transcriptOf($.queries.transcript),
    checkpointsOf($.queries.checkpoints)
  );
  const list = listUpdate(placed.list, message);
  const transcript = transcriptOf($.queries.transcript);
  const step = historyStepOf(
    { ...$.model, list },
    message,
    Option.exists(transcript, hasEarlier)
  );
  const landed = landedFindJump(
    $.props,
    heldOnRequest(
      $.props,
      {
        ...$.model,
        list,
        pendingPlace: placed.pendingPlace,
        history: step.load,
        heldOn: movesAway(message, $.model.list, list)
          ? Option.none()
          : $.model.heldOn,
      },
      detailOf($.queries.detail),
      transcript,
      checkpointsOf($.queries.checkpoints),
      reflows(message, $.model.list)
    ),
    detailOf($.queries.detail),
    transcript
  );
  const next = $.set(landed);

  return step.requestPage
    ? next.run(
        LoadEarlierTranscript.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
        }).pipe(
          Command.map((outcome) => ThreadViewMessage.LoadedEarlier({ outcome }))
        )
      )
    : next;
});

const handleReachedLinkedRequest = ThreadViewDef.update(
  "ReachedLinkedRequest",
  ($, { approvalId, landing }) => {
    const { model, props } = $;
    const settled =
      linkedStateOf(detailOf($.queries.detail), approvalId)._tag === "Settled";
    const placed = settled
      ? model
      : heldOnRequest(
          props,
          {
            ...model,
            heldOn: Option.some(approvalId),
            list: scrollToEnd(model.list),
            pendingPlace: Option.none(),
          },
          detailOf($.queries.detail),
          transcriptOf($.queries.transcript),
          checkpointsOf($.queries.checkpoints),
          false
        );
    const landed = $.set({
      ...placed,
      landed: Option.some(landing),
      lightbox: Option.none(),
      htmlRender: Option.none(),
      findOpen: false,
      findQuery: "",
      findIndex: 0,
      findJump: Option.none(),
      menuOpen: false,
      toolsOpen: false,
      confirmingArchive: false,
      confirmingDelete: false,
      confirmingRefresh: false,
      rewinding: Option.none(),
    }).run(
      FocusLinkedRequest.make({ threadId: props.threadId, approvalId }).pipe(
        Command.map(() => ThreadViewMessage.Ignored())
      )
    );

    return model.panelMaximised || (model.panelOpen && isNarrow(model))
      ? landed.run(
          RequestPanel.make({
            threadId: props.threadId,
            request: PanelRequest.ToggleVisibility(),
          })
        )
      : landed;
  }
);

const handleCopy = ThreadViewDef.update("ClickedCopy", ($, { key, text }) =>
  $.run(
    CopyText.make({ text }).pipe(
      Command.match({
        onSuccess: () => ThreadViewMessage.Copied({ key }),
        onFailure: () => ThreadViewMessage.Ignored(),
      })
    )
  )
);

const handleChangedFind = ThreadViewDef.update(
  "ChangedFind",
  ($, { query }) => {
    const matches = matchesFor(
      detailOf($.queries.detail),
      transcriptOf($.queries.transcript),
      $.model,
      $.props.toolVisibility,
      query
    );

    return revealed(
      { ...$.model, findQuery: query, findJump: Option.none() },
      matches[0],
      0
    );
  }
);

const handleSteppedFind = ThreadViewDef.update("SteppedFind", ($, { step }) => {
  const transcript = transcriptOf($.queries.transcript);
  const matches = matchesFor(
    detailOf($.queries.detail),
    transcript,
    $.model,
    $.props.toolVisibility,
    $.model.findQuery
  );
  const next = findStepOf(
    $.model.findIndex,
    step,
    earlierFound($.queries.find, transcript),
    matches.length
  );

  if (next._tag === "None") {
    return $.model;
  }

  if (next._tag === "Loaded") {
    return revealed(
      { ...$.model, findJump: Option.none() },
      matches[next.index],
      next.index
    );
  }

  return $.evolve({
    findIndex: next.findIndex,
    findJump: Option.some(next.jump),
  }).run(
    LoadTranscriptThrough.make({
      brainId: $.props.brainId,
      threadId: $.props.threadId,
      offset: next.jump.offset,
    }).pipe(
      Command.map((outcome) => ThreadViewMessage.LoadedThrough({ outcome }))
    )
  );
});

const handleRequestedFind = ThreadViewDef.update(
  "RequestedFind",
  ($, { request }) =>
    $.evolve({
      findOpen: true,
      menuOpen: false,
      findQuery: request.query,
      findIndex: 0,
      findFocus: $.model.findFocus + 1,
      findJump: Option.some({
        entryId: request.entryId,
        offset: request.offset,
      }),
    }).run(
      LoadTranscriptThrough.make({
        brainId: $.props.brainId,
        threadId: $.props.threadId,
        offset: request.offset,
      }).pipe(
        Command.map((outcome) => ThreadViewMessage.LoadedThrough({ outcome }))
      )
    )
);

const handleLoadedThrough = ThreadViewDef.update(
  "LoadedThrough",
  ($, { outcome }) =>
    outcome === "failed"
      ? $.evolve({
          findJump: Option.none(),
          error: Option.some(
            "Loading earlier messages to reach the match failed. Step to it again to retry."
          ),
        })
      : $.set(
          landedFindJump(
            $.props,
            $.model,
            detailOf($.queries.detail),
            transcriptOf($.queries.transcript)
          )
        )
);

const startedRename = (
  model: ThreadViewModel,
  thread: Option.Option<ThreadRecord>
): ThreadViewModel => ({
  ...model,
  menuOpen: false,
  renaming: Option.some(
    Option.match(thread, {
      onNone: () => "",
      onSome: (shown) => Option.getOrElse(shown.title, () => ""),
    })
  ),
});

const decodeTitle = Schema.decodeUnknownOption(Title);

export const canRenameThread = (
  props: ThreadViewProps,
  thread: Option.Option<ThreadRecord>
): boolean =>
  !props.isProjectThread && Option.exists(thread, (shown) => !shown.archived);

const handleSubmittedRename = ThreadViewDef.update("SubmittedRename", ($) =>
  Option.match(Option.flatMap($.model.renaming, decodeTitle), {
    onNone: () =>
      $.evolve({
        error: Option.some("A title needs 1 to 200 characters."),
      }),
    onSome: (title) =>
      $.evolve({ error: Option.none(), renaming: Option.none() }).run(
        CairnUi.RenameThread.make({
          input: { threadId: $.props.threadId, title },
        }).pipe(
          Command.match({
            onSuccess: () => ThreadViewMessage.Renamed(),
            onFailure: (failure) =>
              ThreadViewMessage.FailedRename({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
  })
);

const handlePickedMenu = ThreadViewDef.update("PickedMenu", ($, { value }) => {
  const closed = { ...$.model, menuOpen: false };

  if (value === HeaderAction.rename) {
    return canRenameThread($.props, threadOf($.queries.detail))
      ? startedRename(closed, threadOf($.queries.detail))
      : closed;
  }

  if (value === HeaderAction.refresh) {
    return { ...closed, confirmingRefresh: true };
  }

  if (value === HeaderAction.find) {
    return { ...closed, findOpen: true, findFocus: closed.findFocus + 1 };
  }

  if (value === HeaderAction.archive) {
    return {
      ...closed,
      confirmingArchive: canArchiveThread(threadOf($.queries.detail)),
    };
  }

  if (value === HeaderAction.delete) {
    return {
      ...closed,
      confirmingDelete: canDeleteThread(
        threadOf($.queries.detail),
        $.props.isProjectThread
      ),
    };
  }

  if (value === HeaderAction.tools) {
    return { ...closed, toolsOpen: true };
  }

  if (value === HeaderAction.markUnread) {
    return $.evolve({ menuOpen: false }).run(
      markThreadUnread<ThreadViewMessage>(
        $.props.threadId,
        (reason) => ThreadViewMessage.FailedMarkUnread({ reason }),
        ThreadViewMessage.Ignored()
      )
    );
  }

  if (value === HeaderAction.regenerateTitle) {
    if (!canRenameThread($.props, threadOf($.queries.detail))) {
      return closed;
    }

    return $.evolve({ menuOpen: false }).run(
      regenerateThreadTitle<ThreadViewMessage>(
        $.props.threadId,
        (reason) => ThreadViewMessage.FailedRename({ reason }),
        ThreadViewMessage.Ignored()
      )
    );
  }

  if (value === HeaderAction.copyId) {
    return $.evolve({ menuOpen: false }).run(
      CopyText.make({ text: $.props.threadId }).pipe(
        Command.match({
          onSuccess: () => ThreadViewMessage.Copied({ key: "thread-id" }),
          onFailure: () => ThreadViewMessage.Ignored(),
        })
      )
    );
  }

  return Option.match(pickedVisibility(value), {
    onNone: () => closed,
    onSome: (visibility) =>
      $.set(closed).run(
        saveToolVisibility<ThreadViewMessage>(
          visibility,
          (reason) => ThreadViewMessage.FailedVisibility({ reason }),
          ThreadViewMessage.Ignored()
        )
      ),
  });
});

const handlePressedEscape = ThreadViewDef.update("PressedEscape", ($) => {
  if (Option.isSome($.model.lightbox)) {
    return $.evolve({ lightbox: Option.none() });
  }

  if (Option.isSome($.model.htmlRender)) {
    return $.evolve({ htmlRender: Option.none() });
  }

  if ($.model.findOpen) {
    return $.evolve({
      findOpen: false,
      findQuery: "",
      findIndex: 0,
      findJump: Option.none(),
    });
  }

  if (Option.isSome($.model.renaming)) {
    return $.evolve({ renaming: Option.none() });
  }

  if ($.model.confirmingRefresh) {
    return $.evolve({ confirmingRefresh: false });
  }

  if ($.model.confirmingArchive) {
    return $.evolve({ confirmingArchive: false });
  }

  if ($.model.confirmingDelete) {
    return $.evolve({ confirmingDelete: false });
  }

  return $.model;
});

const lastEntryIdOf = (transcript: Option.Option<TranscriptState>): number =>
  Option.match(transcript, {
    onNone: () => -1,
    onSome: (state) => state.items.at(-1)?.entryId ?? -1,
  });

const handleGotOutbox = ThreadViewDef.update(
  "GotOutbox",
  ($, { attachments, requestId, state, steer, text }) => {
    const others = $.model.outbox.filter(
      (entry) => entry.requestId !== requestId
    );

    if (state === "failed") {
      return $.evolve({ outbox: others });
    }

    const held = $.model.outbox.find((entry) => entry.requestId === requestId);

    if (held === undefined && state === "accepted") {
      return $.model;
    }

    const framed =
      held === undefined && !queuesSends(phaseOf(detailOf($.queries.detail)));

    return $.evolve({
      list: (list) => (framed ? anchorSend(list, requestId) : list),
      heldOn: (request) => (framed ? Option.none() : request),
      outbox: [
        ...others,
        {
          requestId,
          text,
          attachments,
          steer,
          state,
          afterEntryId:
            held?.afterEntryId ??
            lastEntryIdOf(transcriptOf($.queries.transcript)),
        },
      ],
    });
  }
);

const prunedOutbox = (
  outbox: ReadonlyArray<OutboxEntry>,
  transcript: Option.Option<TranscriptState>,
  phase: RunPhase
): ReadonlyArray<OutboxEntry> => {
  if (outbox.length === 0 || Option.isNone(transcript)) {
    return outbox;
  }

  const unsent = unsentOutbox(
    keptOutbox(outbox, transcript.value, phase),
    parsedOf(transcript.value.items)
  );

  return unsent.length === outbox.length ? outbox : unsent;
};

const lightboxFrom = (
  images: ReadonlyArray<{ readonly entryId: number; readonly index: number }>,
  index: number
): Lightbox => ({
  images: images.map((image, at) =>
    LightboxImage.Transcript({
      entryId: image.entryId,
      index: image.index,
      alt: `Image ${String(at + 1)}`,
    })
  ),
  index,
  zoom: FIT_ZOOM,
});

export const threadClockTicks = (
  brainId: BrainId,
  interval: Duration.Duration
) =>
  brainClockTicks(brainId, interval).pipe(
    Stream.map((nowMs) => ThreadViewMessage.Ticked({ nowMs }))
  );

const clockTicks = (brainId: BrainId, interval: Duration.Duration) =>
  Subscription.make("clock", Duration.toMillis(interval), (millis) =>
    threadClockTicks(brainId, Duration.millis(millis))
  );

const isPrintable = (payload: { readonly key: string }) =>
  payload.key.length === 1 && payload.key !== " ";

export const isApplePlatform = (userAgent: string): boolean =>
  /Mac|iPhone|iPad|iPod/u.test(userAgent);

export const isFindShortcut = (
  payload: {
    readonly key: string;
    readonly ctrl: boolean;
    readonly meta: boolean;
    readonly alt: boolean;
  },
  apple: boolean
): boolean =>
  payload.key.toLowerCase() === "f" &&
  !payload.alt &&
  (apple ? payload.meta && !payload.ctrl : payload.ctrl && !payload.meta);

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "select",
  "summary",
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="listbox"]',
].join(", ");

export const focusBlocksTyping = (
  focused: Element | null,
  threadId: string
): boolean => {
  if (focused === null) {
    return false;
  }

  if (focused.closest(INTERACTIVE_SELECTOR) !== null) {
    return true;
  }

  const dialog = focused.closest('[role="dialog"], [role="alertdialog"]');

  return (
    dialog !== null &&
    dialog.querySelector(threadViewSelector(threadId)) === null
  );
};

export interface KeyContext {
  readonly model: ThreadViewModel;
  readonly props: ThreadViewProps;
  readonly apple: boolean;
  readonly focused: () => Element | null;
}

export interface KeyPayload {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly composing: boolean;
  readonly editable: boolean;
  readonly defaultPrevented: boolean;
  readonly modal: boolean;
}

const isBusy = (model: ThreadViewModel): boolean =>
  Option.isSome(model.lightbox) ||
  Option.isSome(model.htmlRender) ||
  model.findOpen ||
  Option.isSome(model.renaming);

const escapes = (model: ThreadViewModel): boolean =>
  isBusy(model) ||
  model.confirmingRefresh ||
  model.confirmingArchive ||
  model.confirmingDelete;

const focusedThreadOf = (focused: Element | null): Option.Option<string> =>
  Option.fromNullishOr(
    focused?.closest<HTMLElement>('[data-slot="thread-view"]')?.dataset.thread
  );

export const keysReachView = (
  props: ThreadViewProps,
  focused: Element | null
): boolean => {
  const owner = focusedThreadOf(focused);

  return props.keyboardScope === "panel"
    ? Option.contains(owner, props.threadId)
    : Option.match(owner, {
        onNone: () => true,
        onSome: (threadId) => threadId === props.threadId,
      });
};

export const keyMessage =
  (context: KeyContext) =>
  (payload: KeyPayload): ThreadViewMessage | undefined => {
    const { model, props } = context;
    const overlay = props.keyboardScope === "overlay";

    if (
      payload.composing ||
      payload.defaultPrevented ||
      (!overlay && (payload.modal || props.overlayActive)) ||
      !keysReachView(props, context.focused())
    ) {
      return undefined;
    }

    if (isFindShortcut(payload, context.apple)) {
      return ThreadViewMessage.OpenedFind();
    }

    const busy = isBusy(model);

    if (payload.key === "Escape") {
      return escapes(model) ? ThreadViewMessage.PressedEscape() : undefined;
    }

    return busy ||
      model.menuOpen ||
      payload.editable ||
      payload.ctrl ||
      payload.meta ||
      payload.alt ||
      !isPrintable(payload) ||
      focusBlocksTyping(context.focused(), props.threadId)
      ? undefined
      : ThreadViewMessage.TypedToFocus({ key: payload.key });
  };

const placesOf = (
  machines: Option.Option<Machines>,
  detail: Option.Option<ThreadDetail>
): ReadonlyMap<string, MachinePlace> =>
  new Map<string, MachinePlace>([
    ...placesOfThreads(machines),
    ...Option.match(detail, {
      onNone: () => [],
      onSome: ({ children }) =>
        children.flatMap(({ thread, threadId }) =>
          Option.toArray(placeOfWorkspace(machines, thread.workspace)).map(
            (place) => [threadId, place] as const
          )
        ),
    }),
  ]);

const workspaceLabel = (thread: ThreadRecord): string =>
  Match.valueTags(thread.workspace, {
    ProjectCheckout: ({ branch }) => titleOr(branch, "Project checkout"),
    GitWorktree: ({ branch, baseRef }) =>
      titleOr(branch, `Worktree from ${baseRef}`),
    ScratchDir: () => "Scratch",
    HandFolder: ({ hand }) => `On ${hand}`,
  });

const shownFolderOf = (
  thread: Option.Option<ThreadRecord>,
  projectRoot: Option.Option<string>
): Option.Option<string> =>
  Option.flatMap(thread, (shown) => threadFolderOf(shown, projectRoot));

const panelKeysOf = (props: ThreadViewProps): PanelKeys => {
  if (props.keyboardScope === "overlay") {
    return "overlay";
  }

  if (props.keyboardScope === "panel") {
    return "off";
  }

  return props.overlayActive ? "off" : "page";
};

const untitledOf = (
  props: ThreadViewProps,
  thread: Option.Option<ThreadRecord>,
  sidebar: Option.Option<ShellSidebar>
): string =>
  props.isProjectThread
    ? Option.getOrElse(
        Option.flatMap(thread, (shown) =>
          Option.flatMap(sidebar, (held) =>
            Option.map(
              Option.fromUndefinedOr(
                held.projects.find(
                  (project) => project.projectId === shown.projectId
                )
              ),
              (project) => project.title
            )
          )
        ),
        () => "Project thread"
      )
    : "Untitled thread";

const rowContext = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  activeMatch: Option.Option<string>,
  link: Option.Option<ShownLink>,
  folder: Option.Option<string>,
  sidebar: Option.Option<ShellSidebar>,
  quotable: boolean,
  rewind: Option.Option<RewindActions<ThreadViewMessage>>,
  place: Option.Option<MachinePlace>,
  places: ReadonlyMap<string, MachinePlace>
): RowContext<ThreadViewMessage> => ({
  brainId: props.brainId,
  threadId: props.threadId,
  nowMs: model.nowMs,
  timestampFormat: props.timestampFormat,
  expandedItems: new Set(model.expandedItems),
  expandedMessages: new Set(model.expandedMessages),
  wrapped: new Set(model.wrapped),
  copied: model.copied,
  activeMatch,
  linkedRequest: Option.map(link, (shown) => shown.approvalId),
  onToggleTurn: (key) => ThreadViewMessage.ToggledTurn({ key }),
  onToggleGroup: (key) => ThreadViewMessage.ToggledGroup({ key }),
  onToggleItem: (key) => ThreadViewMessage.ToggledItem({ key }),
  onToggleMessage: (key) => ThreadViewMessage.ToggledMessage({ key }),
  onToggleWrap: (key) => ThreadViewMessage.ToggledWrap({ key }),
  onCopy: (key, text) => ThreadViewMessage.ClickedCopy({ key, text }),
  onReply: quotable
    ? Option.some((text) => ThreadViewMessage.ClickedReply({ text }))
    : Option.none(),
  rewind,
  onOpenImages: (images, index) =>
    ThreadViewMessage.OpenedImages({
      images: images.map(({ entryId, index: at }) => ({ entryId, index: at })),
      index,
    }),
  onOpenUrlImage: (url, alt) => ThreadViewMessage.OpenedUrlImage({ url, alt }),
  onOpenThread: (threadId) =>
    ThreadViewMessage.OpenedThread({ threadId: ThreadId.make(threadId) }),
  onOpenBeside:
    props.keyboardScope === "panel"
      ? Option.none()
      : Option.some((threadId: ThreadId, title: string) =>
          ThreadViewMessage.OpenedBeside({ threadId, title })
        ),
  resolveThread: (threadId) => threadLinkTargetOf(sidebar, threadId),
  onOpenAttachment: (attachmentId) =>
    ThreadViewMessage.ClickedAttachment({ attachmentId }),
  onOpenHtmlRender: (render) => ThreadViewMessage.OpenedHtmlRender({ render }),
  files: Option.map(folder, (root) => ({
    folder: { root, baseDir: "" },
    onOpen: (target: FileTarget) => ThreadViewMessage.OpenedFile({ target }),
    onDownload: Option.some((target: FileTarget) =>
      ThreadViewMessage.ClickedDownloadFile({ path: target.path })
    ),
  })),
  elsewhere: place,
  places,
  onRunInTerminal: Option.map(
    folder,
    () => (command: string) => ThreadViewMessage.RanInTerminal({ command })
  ),
  onReadAloud: speechAvailable()
    ? Option.some((key: string) => ThreadViewMessage.ClickedReadAloud({ key }))
    : Option.none(),
});

const currentTurn = (
  rows: ReadonlyArray<TimelineRow>,
  model: ThreadViewModel
): string => {
  const { place } = model.list;
  const at =
    place._tag === "Row"
      ? rows.findIndex((row) => row.key === place.key)
      : rows.length - 1;
  const upTo = at === -1 ? rows.length - 1 : at;

  return (
    rows.slice(0, upTo + 1).findLast((row) => row._tag === "User")?.key ?? ""
  );
};

const scrollPill = (h: Html.H<ThreadViewMessage>) =>
  h.button
    .key("scroll-to-end")
    .attrs({
      type: "button",
      "data-slot": "scroll-to-end",
      "aria-label": "Scroll to end",
    })
    .class(
      classNames(
        "glass-bar absolute bottom-(--space-3) left-1/2 z-(--layer-raised) inline-flex -translate-x-1/2 cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-ink-2 shadow-(--elevation-2) hover:text-ink-1",
        FOCUS_RING
      ),
      TYPE.small
    )
    .on("click", ThreadViewMessage.ClickedScrollToEnd())
    .children(Icon(h, "ArrowDownToLine", "small"), "Scroll to end");

const openedFrameImage = (image: FrameImage) =>
  ThreadViewMessage.OpenedUrlImage({ url: image.src, alt: image.alt });

const onScreenSlots = (h: Html.H<ThreadViewMessage>, props: ThreadViewProps) =>
  rowSlots(
    (image: ImageRef, position: number) =>
      h.span
        .key(`${String(image.entryId)}:${String(image.index)}`)
        .class("image-frame flex size-full items-center justify-center")
        .children(
          h.img
            .attrs({
              alt: `Image ${String(position + 1)}`,
              crossorigin: "anonymous",
              decoding: "async",
            })
            .class("size-full object-cover")
            .onMount(
              LoadTranscriptImage({
                brainId: props.brainId,
                threadId: props.threadId,
                entryId: image.entryId,
                index: image.index,
              }).pipe(Mount.map(() => ThreadViewMessage.Ignored()))
            ),
          h.span
            .attrs({
              "data-slot": "image-fallback",
              role: "img",
              "aria-label": "Image not loaded",
            })
            .class("items-center justify-center text-ink-3")
            .children(Icon(h, "Image", "small"))
        ),
    (line: ApprovalLine) => requestCard(h, line, Option.some(props.brainId)),
    (attachment: AttachmentRef) =>
      h.span
        .key(attachment.id)
        .class("image-frame flex size-full items-center justify-center")
        .children(
          h.img
            .attrs({
              alt: attachment.name,
              crossorigin: "anonymous",
              decoding: "async",
            })
            .class("size-full object-cover")
            .onMount(
              LoadAttachmentImage({
                brainId: props.brainId,
                localId: Option.none(),
                attachmentId: Option.some(attachment.id),
              }).pipe(Mount.map(() => ThreadViewMessage.Ignored()))
            ),
          h.span
            .attrs({
              "data-slot": "image-fallback",
              role: "img",
              "aria-label": `${attachment.name} not loaded`,
            })
            .class("items-center justify-center text-ink-3")
            .children(Icon(h, "Image", "small"))
        ),
    (render: HtmlRenderRef) =>
      htmlRenderFrame(h, {
        brainId: props.brainId,
        render,
        sizing: "fit",
        onOpenImage: openedFrameImage,
      }),
    folderImageView<ThreadViewMessage>(props, (url, alt) =>
      ThreadViewMessage.OpenedUrlImage({ url, alt })
    ),
    (turn: CheckpointTurn, capture: CapturedCheckpoint) =>
      changedFilesCard(h, props.threadId, turn, capture),
    (key: string) => planImplement(h, props.brainId, props.threadId, key),
    attachmentPreviewButton
  );

const offScreenSlots = (h: Html.H<ThreadViewMessage>) =>
  rowSlots(
    () => h.span.class("block size-full bg-surface-sunken"),
    (line: ApprovalLine) => requestCardPlaceholder(h, line),
    () => h.span.class("block size-full bg-surface-sunken"),
    (render: HtmlRenderRef) =>
      h.div.class("w-full").style({
        height: `${String(htmlRenderFrameHeight(render, HTML_RENDER_COLUMN_WIDTH, Option.none()))}px`,
      }),
    folderImageFrame,
    (_turn: CheckpointTurn, capture: CapturedCheckpoint) =>
      changedFilesFrame(h, capture)
  );

const rowGeometry = (rows: ReadonlyArray<TimelineRow>) => ({
  keys: rows.map((row) => row.key),
  estimate: (index: number) =>
    Option.match(Option.fromUndefinedOr(rows[index]), {
      onNone: () => 0,
      onSome: estimatedRowHeight,
    }),
});

const holdsRequest = (
  { heldOn }: ThreadViewModel,
  rows: ReadonlyArray<TimelineRow>
): boolean =>
  Option.exists(heldOn, (approvalId) =>
    rows.some((row) => row.key === requestRowKey(approvalId))
  );

const offersEnd = (
  model: ThreadViewModel,
  rows: ReadonlyArray<TimelineRow>
): boolean =>
  !isFollowingEnd(model.list) &&
  !holdsRequest(model, rows) &&
  !fitsViewport(model.list, rowGeometry(rows));

const transcriptBody = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  model: ThreadViewModel,
  { entries, rows, transcript: value }: Shown,
  detail: Option.Option<ThreadDetail>,
  link: Option.Option<ShownLink>,
  folder: Option.Option<string>,
  sidebar: Option.Option<ShellSidebar>,
  quotable: boolean,
  rewind: Option.Option<RewindActions<ThreadViewMessage>>,
  found: AsyncResult.AsyncResult<
    { readonly matches: ReadonlyArray<ThreadFindMatch> },
    unknown
  >,
  place: Option.Option<MachinePlace>,
  places: ReadonlyMap<string, MachinePlace>
) => {
  const list = framedList(model.list, rows, entries, model.outbox);
  const matches = model.findOpen
    ? matchesFor(
        detail,
        Option.some(value),
        model,
        props.toolVisibility,
        model.findQuery
      )
    : [];
  const earlier = model.findOpen ? earlierFound(found, Option.some(value)) : [];
  const shownIndex = shownFindIndex(
    model.findIndex,
    earlier.length,
    matches.length
  );
  const activeMatch = Option.map(
    Option.fromUndefinedOr(matches[shownIndex - earlier.length]),
    (match) => match.rowKey
  );
  const context = rowContext(
    props,
    model,
    activeMatch,
    link,
    folder,
    sidebar,
    quotable,
    rewind,
    place,
    places
  );
  const unlinked = { ...context, linkedRequest: Option.none() };
  const live = onScreenSlots(h, props);
  const quiet = offScreenSlots(h);
  const leading = hasEarlier(value)
    ? Option.none()
    : Option.map(Option.fromUndefinedOr(rows[0]), (row) => row.key);
  const leads = (row: TimelineRow): boolean =>
    Option.contains(leading, row.key);

  return h.div.class("relative flex min-h-0 flex-1 flex-col").children(
    hasEarlier(value) &&
      h.div
        .class(
          "flex items-center justify-center gap-(--space-2) py-(--space-2)"
        )
        .children(
          Button(
            h,
            {
              ...buttonDefaults<ThreadViewMessage>(),
              variant: "ghost",
              size: "small",
              isBusy:
                h.isRunning(LoadEarlierTranscript) ||
                h.isRunning(LoadTranscriptThrough),
              onPress: Option.some(ThreadViewMessage.ClickedLoadEarlier()),
            },
            ["Load earlier"]
          ),
          model.history.phase === "paused" &&
            h.span
              .attr("data-slot", "history-retry")
              .class(
                "inline-flex items-center gap-(--space-1) text-ink-3",
                TYPE.small
              )
              .children(
                "Earlier messages did not load.",
                Button(
                  h,
                  {
                    ...buttonDefaults<ThreadViewMessage>(),
                    variant: "ghost",
                    size: "small",
                    isBusy: h.isRunning(LoadEarlierTranscript),
                    onPress: Option.some(
                      ThreadViewMessage.ClickedLoadEarlier()
                    ),
                  },
                  ["Retry"]
                )
              )
        ),
    model.findOpen &&
      findBar(h, {
        listId: model.list.id,
        query: model.findQuery,
        index: shownIndex,
        total: earlier.length + matches.length,
        searching: AsyncResult.isWaiting(found),
        focusToken: model.findFocus,
        onChange: (query) => ThreadViewMessage.ChangedFind({ query }),
        onStep: (step) => ThreadViewMessage.SteppedFind({ step }),
        onClose: ThreadViewMessage.ClosedFind(),
      }),
    rows.length === 0
      ? h.p
          .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
          .children("Nothing here yet.")
      : measuredList(h, list, {
          items: rows,
          itemToKey: (row) => row.key,
          itemToRevision: (row) => rowRevision(row, context),
          itemToView: (row) =>
            timelineRowView(h, row, context, live, leads(row)),
          itemToOffScreenView: (row) =>
            timelineRowView(h, row, unlinked, quiet, leads(row)),
          itemToEstimatedHeightPx: estimatedRowHeight,
          className:
            "min-h-0 flex-1 max-w-(--chat-content-max-width) mx-auto w-full",
          attributes: { "aria-label": "Transcript" },
          toMessage: (message) => ThreadViewMessage.GotList({ message }),
        }),
    timelineMinimap(h, {
      listId: model.list.id,
      marks: userTurnsOf(rows),
      current: currentTurn(rows, model),
      onJump: (key) => ThreadViewMessage.JumpedTo({ key }),
      onIgnored: ThreadViewMessage.Ignored(),
    }),
    offersEnd(model, rows) && scrollPill(h)
  );
};

const hasComposer = (thread: Option.Option<ThreadRecord>): boolean =>
  Option.exists(thread, (shown) => !shown.archived);

const opensTerminal = (
  thread: Option.Option<ThreadRecord>,
  folder: Option.Option<string>
): boolean =>
  Option.isSome(folder) &&
  Option.exists(thread, (shown) => !shown.archived && !shown.deleted);

const handProp = (
  place: Option.Option<MachinePlace>
): { readonly place?: MachinePlace } =>
  Option.match(place, {
    onNone: () => ({}),
    onSome: (shown) => ({ place: shown }),
  });

const footerOf = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  thread: Option.Option<ThreadRecord>,
  history: ReadonlyArray<string>,
  place: Option.Option<MachinePlace>
) =>
  Option.match(thread, {
    onNone: () => null,
    onSome: (shown) =>
      shown.archived
        ? ReadOnlyBarNoDeps(h, {
            key: props.threadId,
            props: { threadId: props.threadId },
          })
        : h.div
            .class(
              "px-(--space-5) pb-(--space-4) max-w-(--chat-content-max-width) mx-auto w-full"
            )
            .children(
              ComposerNoDeps(h, {
                key: props.threadId,
                props: {
                  brainId: props.brainId,
                  target: ComposerTarget.Thread({
                    threadId: props.threadId,
                    model: shown.model,
                    permissions: shown.permissions,
                    modes: modesOffered(shown),
                    working:
                      shown.run.activity === "working" ||
                      shown.run.activity === "preparing",
                    stopRequested:
                      shown.stopRequested || stopAskedThere(shown.run),
                  }),
                  sendShortcut: props.sendShortcut,
                  followUp: props.followUp,
                  workspaceLabel: Option.match(place, {
                    onNone: () => workspaceLabel(shown),
                    onSome: onPlace,
                  }),
                  ...handProp(place),
                  placeholder: Option.isSome(place)
                    ? HAND_THREAD_PLACEHOLDER
                    : THREAD_PLACEHOLDER,
                  history,
                },
                onEmit: {
                  Launching: Function.constUndefined,
                  Sent: Function.constUndefined,
                  Outbox: ({ attachments, requestId, state, steer, text }) =>
                    ThreadViewMessage.GotOutbox({
                      requestId,
                      text,
                      attachments,
                      steer,
                      state,
                    }),
                  CarriedOver: Function.constUndefined,
                  RanCommand: ({ command }) =>
                    command === "find"
                      ? ThreadViewMessage.OpenedFind()
                      : ThreadViewMessage.AskedRefresh(),
                },
              })
            ),
  });

const landsOnWaiting = (
  link: Option.Option<ShownLink>,
  detail: Option.Option<ThreadDetail>
): boolean =>
  Option.exists(
    link,
    ({ approvalId, live }) =>
      live && linkedStateOf(detail, approvalId)._tag === "Waiting"
  );

const isNarrow = ({ narrow }: ThreadViewModel): boolean =>
  Option.getOrElse(narrow, () => false);

const offersAll = (
  sidebar: Option.Option<ShellSidebar>,
  asks: ReadonlyArray<ApprovalId>
): boolean =>
  Option.exists(sidebar, ({ requests }) =>
    asks.every((ask) => requests.some(({ approvalId }) => approvalId === ask))
  );

const requestsInView = (
  list: ListModel,
  shown: Option.Option<Shown>
): ReadonlyArray<ApprovalId> =>
  Option.match(shown, {
    onNone: () => [],
    onSome: ({ rows }) => {
      const inView = rowsInView(list, rowGeometry(rows));

      return rows.flatMap((row) =>
        row._tag === "Approval" && inView.has(row.key)
          ? [row.line.approvalId]
          : []
      );
    },
  });

const linkedStripOf = (
  h: Html.H<ThreadViewMessage>,
  { approvalId, live }: ShownLink,
  threadId: ThreadId,
  detail: Option.Option<ThreadDetail>,
  thread: Option.Option<ThreadRecord>,
  sidebar: Option.Option<ShellSidebar>,
  inView: ReadonlySet<string>
) => {
  const root = Option.match(
    Option.flatMap(thread, ({ lineage }) => lineage),
    { onNone: () => threadId, onSome: ({ rootThreadId }) => rootThreadId }
  );

  const state = linkedStateOf(detail, approvalId);

  return linkedRequestStrip(
    h,
    approvalId,
    state,
    live,
    Option.match(otherRequestsOf(sidebar, root, approvalId, inView), {
      onNone: () => null,
      onSome: ({ count, next }) =>
        h.div
          .key("linked-request-more")
          .class(state._tag === "Settled" ? "shrink-0" : "my-(--space-2)")
          .children(
            Button(
              h,
              {
                ...buttonDefaults<ThreadViewMessage>(),
                size: "small",
                onPress: Option.some(ThreadViewMessage.OpenedRequest(next)),
              },
              [
                `${String(count)} more waiting`,
                Icon(h, "ChevronRight", "small"),
              ]
            )
          ),
    })
  );
};

const queuePanelOf = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  model: ThreadViewModel,
  transcript: Option.Option<TranscriptState>,
  detail: Option.Option<ThreadDetail>
) =>
  Option.match(
    Option.filter(
      transcript,
      () =>
        !Option.exists(
          detail,
          ({ thread }) => thread._tag === "Thread" && thread.archived
        )
    ),
    {
      onNone: () => null,
      onSome: (state) =>
        QueuePanelNoDeps(h, {
          key: props.threadId,
          props: {
            brainId: props.brainId,
            threadId: props.threadId,
            held: state.queue.held,
            phase: phaseOf(detail),
            rows: queuePanelRows(
              state,
              model.outbox,
              parsedOf(state.items),
              phaseOf(detail)
            ),
            keys: panelKeysOf(props),
          },
          onEmit: {
            Withdrew: ({ requestIds }) =>
              ThreadViewMessage.WithdrewQueued({ requestIds }),
          },
        }),
    }
  );

export const toolOutputRevision = (
  output: Readonly<Record<string, string>>
): string => {
  const chunks = Object.values(output);

  return `${String(chunks.length)}:${String(chunks.reduce((total, chunk) => total + chunk.length, 0))}`;
};

export const ThreadViewNoDeps = ThreadViewDef.make({
  init: ({ props }) => ({
    list: listInit(`transcript-${props.threadId}`),
    confirmingRefresh: false,
    rewinding: Option.none(),
    error: Option.none(),
    nowMs: 0,
    recalled: false,
    pendingPlace: Option.none(),
    expandedTurns: [],
    expandedGroups: [],
    expandedItems: [],
    expandedMessages: [],
    wrapped: [],
    copied: Option.none(),
    lightbox: Option.none(),
    htmlRender: Option.none(),
    findOpen: false,
    findQuery: "",
    findIndex: 0,
    findFocus: 0,
    outbox: [],
    menuOpen: false,
    confirmingArchive: false,
    confirmingDelete: false,
    toolsOpen: false,
    renaming: Option.none(),
    findJump: Option.none(),
    history: historyLoadInit,
    panelShown: props.panel,
    panelMaximised: false,
    panelOpen: props.panel !== "none",
    panelTerminal: false,
    lastVisitMs: Option.none(),
    landed: Option.none(),
    heldOn: Option.none(),
    narrow: Option.none(),
  }),
  update: {
    GotList: handleGotList,
    Restored: handleRestored,
    PastedOutside: ($, { file, text }) =>
      Option.match(file, {
        onNone: () =>
          $.run(PasteIntoComposer.make({ text, threadId: $.props.threadId })),
        onSome: (held) =>
          $.run(
            PutInComposer.make({
              scope: threadComposerScope($.props.threadId),
              insert: {
                text: "",
                attachments: [],
                files: [held],
                placement: "append",
              },
            })
          ),
      }),
    FailedVisibility: ($, { reason }) =>
      $.evolve({ error: Option.some(reason) }),
    ClickedLoadEarlier: ($) =>
      $.evolve({ history: askedHistory($.model.history) }).run(
        LoadEarlierTranscript.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
        }).pipe(
          Command.map((outcome) => ThreadViewMessage.LoadedEarlier({ outcome }))
        )
      ),
    LoadedEarlier: ($, { outcome }) =>
      $.evolve({ history: loadedHistory($.model.history, outcome) }),
    AskedRefresh: ($) => $.evolve({ confirmingRefresh: true }),
    CancelledRefresh: ($) => $.evolve({ confirmingRefresh: false }),
    ConfirmedRefresh: handleConfirmedRefresh,
    MintedRefresh: handleMintedRefresh,
    Refreshed: ($, { carry, threadId }) =>
      Option.match(carry, {
        onNone: () => $.emit(ThreadViewEvents.Replaced({ threadId })),
        onSome: (draft) =>
          $.run(
            CarryDraft.make({
              from: threadComposerScope($.props.threadId),
              to: threadComposerScope(threadId),
              draft,
            }).pipe(
              Command.map(() => ThreadViewMessage.CarriedPrompt({ threadId }))
            )
          ),
      }),
    CarriedPrompt: ($, { threadId }) =>
      $.emit(ThreadViewEvents.Replaced({ threadId })),
    AskedRewind: ($, { rewind }) =>
      canRewindThread($.props.isProjectThread, threadOf($.queries.detail))
        ? $.evolve({ rewinding: Option.some(rewind) })
        : $.model,
    CancelledRewind: ($) => $.evolve({ rewinding: Option.none() }),
    ConfirmedRewind: handleConfirmedRewind,
    FailedRefresh: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ToggledSidePanel: ($) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.ToggleVisibility(),
        })
      ),
    ClickedPanel: ($, { panel }) =>
      panel === "none"
        ? $.model
        : $.run(
            RequestPanel.make({
              threadId: $.props.threadId,
              request: PanelRequest.Toggle({
                tab: panel === "work" ? PanelTab.Work() : PanelTab.Goal(),
              }),
            })
          ),
    OpenedFile: ($, { target }) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.Open({
            tab: PanelTab.File({ target, owner: Option.none() }),
          }),
        })
      ),
    OpenedBeside: ($, { threadId, title }) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: openBesideRequest(threadId, title),
        })
      ),
    ClickedDetails: ($) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.Toggle({ tab: PanelTab.Details() }),
        })
      ),
    ChangedSidePanel: ($, { maximised, panel, open, terminal }) => {
      const next = $.evolve({
        panelShown: panel,
        panelMaximised: maximised,
        panelOpen: open,
        panelTerminal: terminal,
      });

      return panel === $.model.panelShown
        ? next
        : next.emit(ThreadViewEvents.ToggledPanel({ panel }));
    },
    FailedSidePanel: ($, { reason }) =>
      $.evolve({ error: Option.some(reason) }),
    OpenedThread: ($, { threadId }) =>
      $.emit(ThreadViewEvents.OpenedThread({ threadId })),
    OpenedRequest: ($, { approvalId, threadId }) =>
      $.emit(ThreadViewEvents.OpenedRequest({ threadId, approvalId })),
    ReachedLinkedRequest: handleReachedLinkedRequest,
    ChangedNarrow: ($, { narrow }) => $.evolve({ narrow: Option.some(narrow) }),
    LeftMissingThread: ($) => $.emit(ThreadViewEvents.LeftMissingThread()),
    OpenedUnseen: ($, { lastVisitMs }) =>
      $.evolve({ lastVisitMs: Option.some(lastVisitMs) }),
    FailedMarkUnread: ($, { reason }) =>
      $.evolve({ error: Option.some(reason) }),
    Ticked: ($, { nowMs }) =>
      $.evolve({
        nowMs,
        outbox: prunedOutbox(
          $.model.outbox,
          transcriptOf($.queries.transcript),
          phaseOf(detailOf($.queries.detail))
        ),
      }),
    ToggledTurn: ($, { key }) =>
      $.evolve({ expandedTurns: (keys) => toggled(keys, key) }),
    ToggledGroup: ($, { key }) =>
      $.evolve({ expandedGroups: (keys) => toggled(keys, key) }),
    ToggledItem: ($, { key }) =>
      $.evolve({ expandedItems: (keys) => toggled(keys, key) }),
    ToggledMessage: ($, { key }) =>
      $.evolve({ expandedMessages: (keys) => toggled(keys, key) }),
    ToggledWrap: ($, { key }) =>
      $.evolve({ wrapped: (keys) => toggled(keys, key) }),
    ClickedCopy: handleCopy,
    ClickedReply: ($, { text }) =>
      $.run(
        PutInComposer.make({
          scope: threadComposerScope($.props.threadId),
          insert: quoteInsert(replyQuote(text)),
        })
      ),
    ClickedReadAloud: ($, { key }) =>
      $.run(ReadRowAloud.make({ threadId: $.props.threadId, rowKey: key })),
    RanInTerminal: ($, { command }) =>
      $.run(
        RequestTerminal.make({
          threadId: $.props.threadId,
          request: TerminalRequest.Run({ command }),
        })
      ),
    Copied: ($, { key }) =>
      $.evolve({ copied: Option.some(key) }).run(
        ClearCopiedLater.make({ key })
      ),
    ClearedCopy: ($, { key }) =>
      Option.contains($.model.copied, key)
        ? $.evolve({ copied: Option.none() })
        : $.model,
    OpenedImages: ($, { images, index }) =>
      $.evolve({ lightbox: Option.some(lightboxFrom(images, index)) }),
    OpenedUrlImage: ($, { alt, url }) =>
      $.evolve({
        lightbox: Option.some({
          images: [LightboxImage.Remote({ url, alt })],
          index: 0,
          zoom: FIT_ZOOM,
        }),
      }),
    SteppedLightbox: ($, { step }) =>
      $.evolve({
        lightbox: Option.map($.model.lightbox, (shown) => ({
          ...shown,
          index: steppedIndex(shown, step),
          zoom: FIT_ZOOM,
        })),
      }),
    ZoomedLightbox: ($, { zoom }) =>
      $.evolve({
        lightbox: Option.map($.model.lightbox, (shown) => ({
          ...shown,
          zoom,
        })),
      }),
    ClosedLightbox: ($) => $.evolve({ lightbox: Option.none() }),
    OpenedHtmlRender: ($, { render }) =>
      $.evolve({ htmlRender: Option.some({ render, zoom: 1 }) }),
    ZoomedHtmlRender: ($, { zoom }) =>
      $.evolve({
        htmlRender: Option.map($.model.htmlRender, (shown) => ({
          ...shown,
          zoom,
        })),
      }),
    ClosedHtmlRender: ($) => $.evolve({ htmlRender: Option.none() }),
    OpenedFind: ($) =>
      $.evolve({
        findOpen: true,
        menuOpen: false,
        findFocus: $.model.findFocus + 1,
      }),
    RequestedFind: handleRequestedFind,
    ChangedFind: handleChangedFind,
    SteppedFind: handleSteppedFind,
    ClosedFind: ($) =>
      $.evolve({
        findOpen: false,
        findQuery: "",
        findIndex: 0,
        findJump: Option.none(),
      }),
    LoadedThrough: handleLoadedThrough,
    ChangedMenu: ($, { open }) => $.evolve({ menuOpen: open }),
    PickedMenu: handlePickedMenu,
    ClosedArchive: ($) => $.evolve({ confirmingArchive: false }),
    ClosedDelete: ($) => $.evolve({ confirmingDelete: false }),
    ClosedTools: ($) => $.evolve({ toolsOpen: false }),
    StartedRename: ($) =>
      canRenameThread($.props, threadOf($.queries.detail))
        ? startedRename($.model, threadOf($.queries.detail))
        : $.model,
    ChangedRename: ($, { title }) => $.evolve({ renaming: Option.some(title) }),
    SubmittedRename: handleSubmittedRename,
    CancelledRename: ($) => $.evolve({ renaming: Option.none() }),
    Renamed: ($) => $.model,
    FailedRename: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedScrollToEnd: ($) =>
      $.evolve({ list: scrollToEnd($.model.list), heldOn: Option.none() }),
    JumpedTo: ($, { key }) =>
      $.evolve({ list: scrollToRow($.model.list, key), heldOn: Option.none() }),
    PressedEscape: handlePressedEscape,
    TypedToFocus: ($, { key }) =>
      $.run(FocusComposer.make({ key, threadId: $.props.threadId })),
    SettledLastRequest: ($) =>
      $.run(ReturnToComposer.make({ threadId: $.props.threadId })),
    GotOutbox: handleGotOutbox,
    WithdrewQueued: ($, { requestIds }) =>
      $.evolve({
        outbox: (outbox) =>
          outbox.filter((entry) => !requestIds.includes(entry.requestId)),
      }),
    ClickedAttachment: ($, { attachmentId }) =>
      $.run(
        DownloadAttachment.make({
          brainId: $.props.brainId,
          attachmentId,
        }).pipe(
          Command.match({
            onSuccess: () => ThreadViewMessage.Ignored(),
            onFailure: (failure) =>
              ThreadViewMessage.FailedDownload({
                reason: `The attachment did not download. ${callFailureText(failure)}`,
              }),
          })
        )
      ),
    FailedDownload: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedDownloadFile: ($, { path }) =>
      $.run(
        DownloadFolderFile.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
          path,
        }).pipe(
          Command.match({
            onSuccess: () => ThreadViewMessage.Ignored(),
            onFailure: (failure) =>
              ThreadViewMessage.FailedDownload({
                reason: folderDownloadFailureText(failure),
              }),
          })
        )
      ),
    Ignored: ($) => $.model,
  },
  subscriptions: ($) => {
    const thread = threadOf($.queries.detail);
    const working = isWorking(thread);
    const { brainId, threadId } = $.props;
    const inFront =
      $.props.keyboardScope === "overlay" ||
      ($.props.keyboardScope === "page" && !$.props.overlayActive);

    return [
      $.model.recalled
        ? !$.model.list.scrolling &&
          rememberThread(brainId, threadId, rememberedOf($.model))
        : recallThread(brainId, threadId, (remembered) =>
            ThreadViewMessage.Restored({ remembered })
          ),
      inFront &&
        Subscription.make("composer-opening-focus", threadId, () =>
          openingFocus(
            composerSelector(threadId),
            linkedStripSelector(threadId)
          )
        ),
      inFront &&
        hasComposer(thread) &&
        !isBusy($.model) &&
        Subscription.make("composer-stray-paste", threadId, () =>
          strayPastes(
            composerSelector(threadId),
            (target) =>
              focusBlocksTyping(
                target instanceof Element ? target : null,
                threadId
              ),
            ({ file, text }) => ThreadViewMessage.PastedOutside({ text, file })
          )
        ),
      $.props.keyboardScope !== "panel" &&
        Option.isSome(transcriptOf($.queries.transcript)) &&
        findRequestsOf(threadId, (request) =>
          ThreadViewMessage.RequestedFind({ request })
        ),
      clockTicks(brainId, working ? TICK_WORKING : TICK_IDLE),
      Subscription.make("markdown-copies", $.model.list.id, (listId) =>
        markdownCopies(`#${CSS.escape(listId)}`)
      ),
      HtmlSubscription.onMediaQuery(NARROW_VIEWPORT, (narrow) =>
        ThreadViewMessage.ChangedNarrow({ narrow })
      ),
      HtmlSubscription.onDocument(
        "keydown",
        keyMessage({
          model: $.model,
          props: $.props,
          apple: isApplePlatform(globalThis.navigator.userAgent),
          focused: () => globalThis.document.activeElement,
        }),
        { preventDefault: true }
      ),
    ];
  },
  view: (h, model) => {
    const { props } = h;
    const thread = threadOf(h.queries.detail);
    const detail = detailOf(h.queries.detail);
    const goal = AsyncResult.isSuccess(h.queries.goal)
      ? Option.flatMap(h.queries.goal.value.state, goalChipOf)
      : Option.none();
    const canRefresh = Option.exists(
      thread,
      (shown) =>
        Option.isNone(shown.lineage) &&
        !shown.archived &&
        shown.workspace._tag !== "ScratchDir"
    );
    const folder = shownFolderOf(thread, props.projectRoot);
    const machines = machinesOf(h.queries.machines);
    const place = Option.flatMap(thread, ({ workspace }) =>
      placeOfWorkspace(machines, workspace)
    );
    const link = shownLink(props, h.reads.openedLink);
    const transcriptState = transcriptOf(h.queries.transcript);
    const history = Option.match(transcriptState, {
      onNone: (): ReadonlyArray<string> => [],
      onSome: (state) => userPromptsOf(parsedOf(state.items)),
    });

    const sidebar = sidebarOf(h.queries.sidebar);
    const drawn = shownOf(
      props,
      model,
      detail,
      transcriptState,
      checkpointsOf(h.queries.checkpoints)
    );
    const asks = descendantAsksOf(detail, props.threadId).map(
      ({ line }) => line.approvalId
    );
    const givesWay =
      isNarrow(model) &&
      landsOnWaiting(link, detail) &&
      offersAll(sidebar, asks);
    const header = threadHeader(h, {
      thread,
      untitled: untitledOf(props, thread, sidebar),
      place,
      namesProject: props.isProjectThread,
      panel: model.panelShown,
      goal,
      context: Option.flatMap(transcriptState, (state) => state.context),
      canRefresh,
      confirmingRefresh: model.confirmingRefresh,
      refreshing:
        h.isRunning(MintId) || h.isRunning(CairnUi.RefreshProjectThread),
      renaming: model.renaming,
      canRename: canRenameThread(props, thread),
      renameBusy: h.isRunning(CairnUi.RenameThread),
      brainId: props.brainId,
      threadId: props.threadId,
      confirmingArchive: model.confirmingArchive,
      onArchiveClosed: ThreadViewMessage.ClosedArchive(),
      confirmingDelete: model.confirmingDelete,
      onDeleteClosed: ThreadViewMessage.ClosedDelete(),
      toolsOpen: model.toolsOpen,
      onToolsClosed: ThreadViewMessage.ClosedTools(),
      menuOpen: model.menuOpen,
      visibility: props.toolVisibility,
      onOpenThread: (threadId) => ThreadViewMessage.OpenedThread({ threadId }),
      onPanel: (panel) => ThreadViewMessage.ClickedPanel({ panel }),

      onCancelRefresh: ThreadViewMessage.CancelledRefresh(),
      onConfirmRefresh: ThreadViewMessage.ConfirmedRefresh(),
      onStartRename: ThreadViewMessage.StartedRename(),
      onChangeRename: (title) => ThreadViewMessage.ChangedRename({ title }),
      onSubmitRename: ThreadViewMessage.SubmittedRename(),
      onCancelRename: ThreadViewMessage.CancelledRename(),
      onMenuOpen: (open) => ThreadViewMessage.ChangedMenu({ open }),
      onMenuPick: (value) => ThreadViewMessage.PickedMenu({ value }),
      onTogglePanel: ThreadViewMessage.ToggledSidePanel(),
      onDetails: ThreadViewMessage.ClickedDetails(),
      panelOpen: model.panelOpen,
    });

    const transcript = Option.match(drawn, {
      onNone: () =>
        AsyncResult.isFailure(h.queries.transcript)
          ? transcriptUnopened(
              h,
              isThreadMissing(h.queries.transcript),
              ThreadViewMessage.LeftMissingThread()
            )
          : transcriptOpening(h),
      onSome: (opened) =>
        transcriptBody(
          h,
          props,
          model,
          opened,
          detail,
          link,
          folder,
          sidebar,
          hasComposer(thread),
          canRewindThread(props.isProjectThread, thread)
            ? Option.some({
                busy:
                  isWorking(thread) ||
                  h.isRunning(MintId) ||
                  h.isRunning(CairnUi.RefreshProjectThread),
                onEditFrom: (entryId: number) =>
                  ThreadViewMessage.AskedRewind({
                    rewind: { kind: "editFrom", entryId },
                  }),
                onForkAfter: (entryId: number) =>
                  ThreadViewMessage.AskedRewind({
                    rewind: { kind: "forkAfter", entryId },
                  }),
              })
            : Option.none(),
          h.queries.find,
          place,
          placesOf(machines, detail)
        ),
    });

    const beside = props.keyboardScope === "panel";

    return h.div
      .attrs({ "data-slot": "thread-view", "data-thread": props.threadId })
      .class("flex min-h-0 min-w-0 flex-1")
      .children(
        h.section
          .key("thread-main")
          .attr("aria-label", "Thread")
          .class(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            model.panelMaximised && "lg:hidden"
          )
          .children(
            h.div
              .key("thread-header")
              .class("contents")
              .children(!beside && header),
            h.div
              .key("thread-visits")
              .class("contents")
              .children(
                ThreadVisitsNoDeps(h, {
                  key: props.threadId,
                  props: { threadId: props.threadId },
                  onEmit: {
                    OpenedUnseen: ({ lastVisitMs }) =>
                      ThreadViewMessage.OpenedUnseen({ lastVisitMs }),
                  },
                })
              ),
            h.div
              .key("thread-linked-request")
              .class("contents")
              .children(
                RequestLander(h, {
                  key: props.threadId,
                  props: {
                    landing: Option.filter(
                      link,
                      ({ approvalId, landing }) =>
                        model.recalled &&
                        Option.isSome(model.narrow) &&
                        Option.isSome(transcriptState) &&
                        hasLanding(linkedStateOf(detail, approvalId)) &&
                        !Option.contains(model.landed, landing)
                    ),
                  },
                  onEmit: {
                    Reached: ({ approvalId, landing }) =>
                      ThreadViewMessage.ReachedLinkedRequest({
                        approvalId,
                        landing,
                      }),
                  },
                }),
                Option.isSome(link) &&
                  linkedStripOf(
                    h,
                    link.value,
                    props.threadId,
                    detail,
                    thread,
                    sidebar,
                    new Set([
                      ...(givesWay ? [] : asks),
                      ...requestsInView(model.list, drawn),
                    ])
                  )
              ),
            h.div
              .key("thread-parent-banner")
              .attrs({
                "data-slot": "thread-requests",
                hidden: givesWay ? "" : undefined,
              })
              .class(!givesWay && "contents")
              .children(
                ThreadRequestsNoDeps(h, {
                  key: props.threadId,
                  props: { threadId: props.threadId, brainId: props.brainId },
                  onEmit: {
                    SettledLast: () => ThreadViewMessage.SettledLastRequest(),
                    OpenedThread: ({ threadId }) =>
                      ThreadViewMessage.OpenedThread({ threadId }),
                  },
                })
              ),
            h.div
              .key("thread-transcript")
              .class("contents")
              .children(transcript),
            h.div
              .key("thread-run-failure")
              .class("contents")
              .children(
                RunBannerNoDeps(h, {
                  key: props.threadId,
                  props: {
                    brainId: props.brainId,
                    threadId: props.threadId,
                    ...handProp(place),
                  },
                })
              ),
            h.div
              .key("thread-error")
              .class("contents")
              .children(
                Option.isSome(model.error) &&
                  h.p
                    .attr("role", "alert")
                    .class("px-(--space-4) text-tone-failed", TYPE.small)
                    .children(model.error.value)
              ),
            h.div
              .key("thread-read-aloud")
              .class("contents")
              .children(
                ReadAloudBarNoDeps(h, {
                  key: props.threadId,
                  props: { threadId: props.threadId },
                })
              ),
            h.div
              .key("thread-queue")
              .class("contents")
              .children(queuePanelOf(h, props, model, transcriptState, detail)),
            h.div
              .key("thread-footer")
              .class("contents")
              .children(footerOf(h, props, thread, history, place)),
            h.div
              .key("thread-terminal")
              .class("contents")
              .children(
                !beside &&
                  !model.panelTerminal &&
                  TerminalDrawerNoDeps(h, {
                    key: props.threadId,
                    onEmit: { Dismissed: () => ThreadViewMessage.Ignored() },
                    props: {
                      brainId: props.brainId,
                      threadId: props.threadId,
                      available: opensTerminal(thread, folder),
                      hasComposer: hasComposer(thread),
                      keys: panelKeysOf(props),
                    },
                  })
              ),
            h.div
              .key("thread-announcer")
              .class("contents")
              .children(
                RunAnnouncerNoDeps(h, {
                  key: props.threadId,
                  props: { brainId: props.brainId, threadId: props.threadId },
                })
              ),
            h.div
              .key("thread-selection")
              .class("contents")
              .children(
                !beside &&
                  SelectionToolbarNoDeps(h, {
                    key: props.threadId,
                    props: {
                      threadId: props.threadId,
                      quotable: hasComposer(thread),
                    },
                  })
              )
          ),
        h.div
          .key("thread-panel")
          .class("contents")
          .children(
            !beside &&
              SidePanelNoDeps(h, {
                key: props.threadId,
                props: {
                  brainId: props.brainId,
                  threadId: props.threadId,
                  root: folder,
                  initial: props.panel,
                  changes: Option.isSome(folder) && showsChanges(thread),
                  goal: Option.isSome(goal),
                  terminal: opensTerminal(thread, folder),
                  keys: panelKeysOf(props),
                  escapeHeld: escapes(model),
                  hasComposer: hasComposer(thread),
                  ...handProp(place),
                },
                onEmit: {
                  Changed: ({ maximised, panel, open, terminal }) =>
                    ThreadViewMessage.ChangedSidePanel({
                      panel,
                      maximised,
                      open,
                      terminal,
                    }),
                  OpenedThread: ({ threadId }) =>
                    ThreadViewMessage.OpenedThread({ threadId }),
                  OpenedImage: ({ alt, url }) =>
                    ThreadViewMessage.OpenedUrlImage({ url, alt }),
                  Failed: ({ reason }) =>
                    ThreadViewMessage.FailedSidePanel({ reason }),
                },
              })
          ),
        h.div
          .key("thread-rewind")
          .class("contents")
          .children(
            rewindSheet(h, {
              rewind: model.rewinding,
              busy:
                h.isRunning(MintId) ||
                h.isRunning(CairnUi.RefreshProjectThread),
              onCancel: ThreadViewMessage.CancelledRewind(),
              onConfirm: ThreadViewMessage.ConfirmedRewind(),
            })
          ),
        h.div
          .key("thread-html-render")
          .class("contents")
          .children(
            Option.match(model.htmlRender, {
              onNone: () => null,
              onSome: (shown) =>
                htmlRenderDialogView(h, shown, {
                  brainId: props.brainId,
                  onClose: ThreadViewMessage.ClosedHtmlRender(),
                  onZoom: (zoom) =>
                    ThreadViewMessage.ZoomedHtmlRender({ zoom }),
                  onOpenImage: openedFrameImage,
                }),
            })
          ),
        h.div
          .key("thread-lightbox")
          .class("contents")
          .children(
            Option.match(model.lightbox, {
              onNone: () => null,
              onSome: (shown) =>
                lightboxView(h, shown, {
                  brainId: props.brainId,
                  threadId: props.threadId,
                  onClose: ThreadViewMessage.ClosedLightbox(),
                  onStep: (step) => ThreadViewMessage.SteppedLightbox({ step }),
                  onZoom: (zoom) => ThreadViewMessage.ZoomedLightbox({ zoom }),
                  onLoaded: ThreadViewMessage.Ignored(),
                  onIgnored: ThreadViewMessage.Ignored(),
                  canAddToChat: hasComposer(thread),
                }),
            })
          )
      );
  },
});
