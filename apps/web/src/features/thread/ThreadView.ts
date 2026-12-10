import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  HtmlRenderRef,
} from "@cairn/domain/HtmlRender";
import { AttachmentId, BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import { AttachmentRef, ModelSpec, Title } from "@cairn/domain/Types";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Function,
  Match,
  Option,
  Schedule,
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
} from "../../domain/ClientSettings.ts";
import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_STRONG,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SCRIM_CLASS } from "../../kit/Sheet.ts";
import {
  DownloadAttachment,
  LoadEarlierTranscript,
} from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { CopyText, MintId } from "../../queries/ClientCommands.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import { hasEarlier } from "../../queries/TranscriptState.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type { TranscriptItem } from "../../queries/TranscriptWire.ts";
import { Message as ListMessage } from "../../timeline/list/Message.ts";
import {
  isFollowingEnd,
  Model as ListModel,
  init as listInit,
} from "../../timeline/list/Model.ts";
import {
  scrollToEnd,
  scrollToRow,
  update as listUpdate,
} from "../../timeline/list/Update.ts";
import { measuredList } from "../../timeline/list/View.ts";
import {
  callFailureText,
  commandFailureText,
  describeThreadState,
  runFailureText,
  titleOr,
} from "../Describe.ts";
import { resolveFallbackModel } from "../models/ModelResolution.ts";
import { ApprovalCardNoDeps, approvalTitle } from "./ApprovalCard.ts";
import { LoadAttachmentImage } from "./AttachmentImage.ts";
import { ComposerNoDeps, ComposerTarget, OutboxState } from "./Composer.ts";
import { FileTarget } from "./FileLinks.ts";
import { FilePreviewPanelNoDeps } from "./FilePreviewPanel.ts";
import { GoalPanelNoDeps } from "./GoalPanel.ts";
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
import { MakeProjectThreadNoDeps } from "./MakeProjectThread.ts";
import { findBar } from "./ThreadFindBar.ts";
import {
  canArchiveThread,
  HeaderAction,
  threadHeader,
} from "./ThreadHeader.ts";
import type { ThreadLinkTarget } from "./ThreadLinks.ts";
import { timelineMinimap } from "./TimelineMinimap.ts";
import { LoadTranscriptImage } from "./TranscriptImage.ts";
import {
  findMatches,
  makeRowsMemo,
  OutboxEntry,
  parseTranscriptItems,
  ToolVisibility,
  unsentOutbox,
  userPromptsOf,
  userTurnsOf,
} from "./TranscriptModel.ts";
import type {
  DeriveContext,
  FindMatch,
  RowsMemo,
  RunPhase,
  SubagentChild,
  TimelineRow,
} from "./TranscriptModel.ts";
import type { ImageRef, ParsedEntry } from "./TranscriptParse.ts";
import {
  estimatedRowHeight,
  rowRevision,
  rowSlots,
  timelineRowView,
} from "./TranscriptView.ts";
import type { RowContext } from "./TranscriptView.ts";
import { WorkPanelNoDeps } from "./WorkPanel.ts";

export const ThreadPanel = Schema.Literals(["none", "work", "goal"]);

export type ThreadPanel = typeof ThreadPanel.Type;

const ImageAt = Schema.Struct({ entryId: Schema.Finite, index: Schema.Finite });

export const ThreadViewMessage = UiSchema.TaggedEnum({
  GotList: { message: ListMessage },
  ClickedLoadEarlier: {},
  AskedRefresh: {},
  CancelledRefresh: {},
  ConfirmedRefresh: {},
  MintedRefresh: {
    threadId: Schema.String,
    fallback: Schema.Option(ModelSpec),
  },
  Refreshed: { threadId: ThreadId },
  FailedRefresh: { reason: Schema.String },
  ClickedPanel: { panel: ThreadPanel },
  OpenedFile: { target: FileTarget },
  ClosedFile: {},
  OpenedThread: { threadId: ThreadId },
  Ticked: { nowMs: Schema.Finite },
  ToggledTurn: { key: Schema.String },
  ToggledGroup: { key: Schema.String },
  ToggledItem: { key: Schema.String },
  ToggledMessage: { key: Schema.String },
  ToggledWrap: { key: Schema.String },
  ClickedCopy: { key: Schema.String, text: Schema.String },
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
  ChangedFind: { query: Schema.String },
  SteppedFind: { step: Schema.Finite },
  ClosedFind: {},
  ChangedMenu: { open: Schema.Boolean },
  PickedMenu: { value: Schema.String },
  ClosedArchive: {},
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
  GotOutbox: {
    requestId: Schema.String,
    text: Schema.String,
    attachments: Schema.Array(AttachmentRef),
    steer: Schema.Boolean,
    state: OutboxState,
  },
  ClickedAttachment: { attachmentId: AttachmentId },
  FailedDownload: { reason: Schema.String },
  Ignored: {},
});

export type ThreadViewMessage = typeof ThreadViewMessage.Type;

export const ThreadViewEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  ToggledPanel: { panel: ThreadPanel },
  Replaced: { threadId: ThreadId },
});

export const KeyboardScope = Schema.Literals(["page", "overlay"]);

export type KeyboardScope = typeof KeyboardScope.Type;

export const ThreadViewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  sendShortcut: SendShortcut,
  followUp: FollowUpBehaviour,
  timestampFormat: TimestampFormat,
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
  error: Schema.Option(Schema.String),
  nowMs: Schema.Finite,
  visibility: ToolVisibility,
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
  renaming: Schema.Option(Schema.String),
  autoLoadedAt: Schema.Finite,
  file: Schema.Option(FileTarget),
});

export type ThreadViewModel = typeof ThreadViewModel.Type;

export const COPIED_FOR = Duration.millis(1500);

export const AUTO_LOAD_TOP_PX = 240;

export const TICK_WORKING = Duration.seconds(1);

export const TICK_IDLE = Duration.seconds(30);

export const threadViewSelector = (threadId: string): string =>
  `[data-slot="thread-view"][data-thread="${threadId}"]`;

export const composerSelector = (threadId: string): string =>
  `${threadViewSelector(threadId)} textarea[aria-label="Message"]`;

const ThreadViewDef = Html.component({
  name: "ThreadView",
  props: ThreadViewProps,
  model: ThreadViewModel,
  message: ThreadViewMessage,
  events: ThreadViewEvents,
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
    settings: {
      query: CairnUi.SettingsView,
      args: ({ model }) =>
        model.confirmingRefresh ? { key: BRAIN_KEY } : undefined,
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

type DetailResult = AsyncResult.AsyncResult<
  { readonly state: Option.Option<ThreadDetail> },
  unknown
>;

const detailOf = (result: DetailResult): Option.Option<ThreadDetail> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const threadOf = (result: DetailResult): Option.Option<ThreadRecord> =>
  Option.flatMap(detailOf(result), ({ thread }) =>
    thread._tag === "Thread" ? Option.some(thread) : Option.none()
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

const transcriptOf = (
  result: AsyncResult.AsyncResult<TranscriptState, unknown>
): Option.Option<TranscriptState> =>
  AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none();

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
      activity: child.thread.run.activity,
      pendingRequests: detail.descendantRequests.filter(
        (line) =>
          line.approval.threadId === child.threadId &&
          line.approval.status === "pending" &&
          line.approval.route === "user"
      ).length,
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

const deriveContext = (
  detail: Option.Option<ThreadDetail>,
  transcript: TranscriptState,
  model: ThreadViewModel,
  expandAll: boolean
): DeriveContext => {
  const thread = Option.flatMap(detail, ({ thread: state }) =>
    state._tag === "Thread" ? Option.some(state) : Option.none()
  );

  return {
    phase: Option.match(thread, {
      onNone: () => "other" as const,
      onSome: (shown) => PHASE[shown.run.activity],
    }),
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
    visibility: model.visibility,
    expandedTurns: new Set(model.expandedTurns),
    expandedGroups: new Set(model.expandedGroups),
    expandAll,
    outbox: model.outbox,
  };
};

const derive = (
  detail: Option.Option<ThreadDetail>,
  transcript: TranscriptState,
  model: ThreadViewModel,
  expandAll: boolean
): Derived => {
  const parsed = parsedRecordOf(transcript.items);
  const memo = expandAll ? parsed.expanded : parsed.collapsed;

  return {
    entries: parsed.entries,
    rows: memo.rows(
      parsed.entries,
      deriveContext(detail, transcript, model, expandAll),
      [
        transcript.live,
        detail,
        model.visibility,
        model.expandedTurns,
        model.expandedGroups,
        model.outbox,
      ]
    ),
  };
};

const matchesFor = (
  detail: Option.Option<ThreadDetail>,
  transcript: Option.Option<TranscriptState>,
  model: ThreadViewModel,
  query: string
): ReadonlyArray<FindMatch> =>
  Option.match(transcript, {
    onNone: () => [],
    onSome: (state) =>
      findMatches(derive(detail, state, model, true).rows, query),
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
      };

const handleConfirmedRefresh = ThreadViewDef.update("ConfirmedRefresh", ($) => {
  const fallback = AsyncResult.isSuccess($.queries.settings)
    ? Option.flatMap($.queries.settings.value.state, resolveFallbackModel)
    : Option.none();

  return $.evolve({ confirmingRefresh: false, error: Option.none() }).run(
    MintId.make({ prefix: "thread" }).pipe(
      Command.map((threadId) =>
        ThreadViewMessage.MintedRefresh({ threadId, fallback })
      )
    )
  );
});

const handleMintedRefresh = ThreadViewDef.update(
  "MintedRefresh",
  ($, { threadId, fallback }) => {
    const thread = threadOf($.queries.detail);

    if (Option.isNone(thread)) {
      return $.evolve({
        error: Option.some("This thread is not loaded yet. Try again."),
      });
    }

    const current = thread.value;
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
            workspace: current.workspace,
            modeCeiling: current.modeCeiling,
            permissions: current.permissions,
            budget: {
              maxListMicros: current.budget.maxListMicros,
              maxTokens: current.budget.maxTokens,
              warnPercent: current.budget.warnPercent,
            },
          },
        },
      }).pipe(
        Command.match({
          onSuccess: () => ThreadViewMessage.Refreshed({ threadId: fresh }),
          onFailure: (failure) =>
            ThreadViewMessage.FailedRefresh({
              reason: commandFailureText(failure),
            }),
        })
      )
    );
  }
);

const handleGotList = ThreadViewDef.update("GotList", ($, { message }) => {
  const list = listUpdate($.model.list, message);
  const transcript = transcriptOf($.queries.transcript);
  const nearTop =
    message._tag === "Scrolled" &&
    message.byUser &&
    message.scrollTop < AUTO_LOAD_TOP_PX;
  const offset = Option.match(transcript, {
    onNone: () => -1,
    onSome: (state) => (hasEarlier(state) ? state.entriesOffset : -1),
  });

  if (!nearTop || offset === -1 || offset === $.model.autoLoadedAt) {
    return $.evolve({ list });
  }

  return $.evolve({ list, autoLoadedAt: offset }).run(
    LoadEarlierTranscript.make({
      brainId: $.props.brainId,
      threadId: $.props.threadId,
    })
  );
});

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
      query
    );

    return revealed({ ...$.model, findQuery: query }, matches[0], 0);
  }
);

const handleSteppedFind = ThreadViewDef.update("SteppedFind", ($, { step }) => {
  const matches = matchesFor(
    detailOf($.queries.detail),
    transcriptOf($.queries.transcript),
    $.model,
    $.model.findQuery
  );

  if (matches.length === 0) {
    return $.model;
  }

  const index =
    ($.model.findIndex + step + matches.length * 2) % matches.length;

  return revealed($.model, matches[index], index);
});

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
      $.evolve({ error: Option.none() }).run(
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

const isVisibility = (value: string): value is ToolVisibility =>
  value === "showAll" || value === "hideSuccessful" || value === "hideAll";

const handlePickedMenu = ThreadViewDef.update("PickedMenu", ($, { value }) => {
  const closed = { ...$.model, menuOpen: false };

  if (value === HeaderAction.rename) {
    return canRenameThread($.props, threadOf($.queries.detail))
      ? startedRename(closed, threadOf($.queries.detail))
      : closed;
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

  return isVisibility(value) ? { ...closed, visibility: value } : closed;
});

const handlePressedEscape = ThreadViewDef.update("PressedEscape", ($) => {
  if (Option.isSome($.model.lightbox)) {
    return $.evolve({ lightbox: Option.none() });
  }

  if (Option.isSome($.model.htmlRender)) {
    return $.evolve({ htmlRender: Option.none() });
  }

  if ($.model.findOpen) {
    return $.evolve({ findOpen: false, findQuery: "", findIndex: 0 });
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

  return Option.isSome($.model.file)
    ? $.evolve({ file: Option.none() })
    : $.model;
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

    return $.evolve({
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
  transcript: Option.Option<TranscriptState>
): ReadonlyArray<OutboxEntry> => {
  if (outbox.length === 0 || Option.isNone(transcript)) {
    return outbox;
  }

  const unsent = unsentOutbox(outbox, parsedOf(transcript.value.items));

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

const clockTicks = (interval: Duration.Duration) =>
  Subscription.make("clock", Duration.toMillis(interval), (millis) =>
    Stream.fromEffectSchedule(
      Clock.currentTimeMillis,
      Schedule.spaced(Duration.millis(millis))
    ).pipe(Stream.map((nowMs) => ThreadViewMessage.Ticked({ nowMs })))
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
  Option.isSome(model.file);

export const keyMessage =
  (context: KeyContext) =>
  (payload: KeyPayload): ThreadViewMessage | undefined => {
    const { model, props } = context;
    const overlay = props.keyboardScope === "overlay";

    if (
      payload.composing ||
      payload.defaultPrevented ||
      (!overlay && (payload.modal || props.overlayActive))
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

const workspaceLabel = (thread: ThreadRecord): string =>
  Match.valueTags(thread.workspace, {
    ProjectCheckout: ({ branch }) => titleOr(branch, "Project checkout"),
    GitWorktree: ({ branch, baseRef }) =>
      titleOr(branch, `Worktree from ${baseRef}`),
    ScratchDir: () => "Scratch",
  });

export const threadFolderOf = (
  thread: Option.Option<ThreadRecord>,
  projectRoot: Option.Option<string>
): Option.Option<string> =>
  Option.flatMap(thread, ({ workspace }) =>
    Option.orElse(workspace.path, () =>
      workspace._tag === "ProjectCheckout" ? projectRoot : Option.none()
    )
  );

const filePanel = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  root: string,
  target: FileTarget
) => [
  h.div
    .key("file-scrim")
    .class(SCRIM_CLASS, "lg:hidden")
    .attr("aria-hidden", "true")
    .on("click", ThreadViewMessage.ClosedFile()),
  h.aside
    .key("file-panel")
    .attrs({
      "data-slot": "thread-panel",
      "data-panel": "file",
      "aria-label": "File preview",
    })
    .class(
      "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex h-[85%] flex-col overflow-hidden rounded-t-(--radius-large) bg-surface-overlay shadow-(--elevation-3)",
      "lg:static lg:z-auto lg:h-auto lg:w-[min(42rem,48%)] lg:shrink-0 lg:rounded-none lg:border-l lg:border-stroke-1 lg:bg-surface-panel lg:shadow-none"
    )
    .children(
      FilePreviewPanelNoDeps(h, {
        key: `${props.threadId}:${target.path}`,
        props: {
          brainId: props.brainId,
          threadId: props.threadId,
          root,
          target,
        },
        onEmit: {
          Opened: ({ target: next }) =>
            ThreadViewMessage.OpenedFile({ target: next }),
          Closed: () => ThreadViewMessage.ClosedFile(),
          OpenedImage: ({ alt, url }) =>
            ThreadViewMessage.OpenedUrlImage({ url, alt }),
        },
      })
    ),
];

const panelBody = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  model: ThreadViewModel,
  folder: Option.Option<string>
) => {
  if (Option.isSome(model.file) && Option.isSome(folder)) {
    return filePanel(h, props, folder.value, model.file.value);
  }

  if (props.panel === "none") {
    return null;
  }

  const title = props.panel === "work" ? "Work" : "Goal";

  return [
    h.div
      .key("panel-scrim")
      .class(SCRIM_CLASS, "lg:hidden")
      .attr("aria-hidden", "true")
      .on("click", ThreadViewMessage.ClickedPanel({ panel: "none" })),
    h.aside
      .key("panel")
      .attrs({
        "data-slot": "thread-panel",
        "data-panel": props.panel,
        "aria-label": title,
      })
      .class(
        "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex max-h-[85%] flex-col gap-(--space-3) overflow-y-auto rounded-t-(--radius-large) bg-surface-overlay p-(--space-4) shadow-(--elevation-3)",
        "lg:static lg:z-auto lg:max-h-none lg:w-[20rem] lg:shrink-0 lg:rounded-none lg:border-l lg:border-stroke-1 lg:bg-surface-panel lg:shadow-none"
      )
      .children(
        h.div.class("flex items-center justify-between").children(
          h.h2.class("text-ink-1", WEIGHT_STRONG).children(title),
          IconButton(
            h,
            {
              ...buttonDefaults<ThreadViewMessage>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(
                ThreadViewMessage.ClickedPanel({ panel: "none" })
              ),
            },
            `Close ${title.toLowerCase()} panel`,
            Icon(h, "X")
          )
        ),
        props.panel === "work"
          ? WorkPanelNoDeps(h, {
              key: props.threadId,
              props: { threadId: props.threadId },
              onEmit: {
                OpenedThread: ({ threadId }) =>
                  ThreadViewMessage.OpenedThread({ threadId }),
              },
            })
          : GoalPanelNoDeps(h, {
              key: props.threadId,
              props: { threadId: props.threadId },
            })
      ),
  ];
};

const rowContext = (
  props: ThreadViewProps,
  model: ThreadViewModel,
  activeMatch: Option.Option<string>,
  folder: Option.Option<string>,
  sidebar: Option.Option<ShellSidebar>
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
  onToggleTurn: (key) => ThreadViewMessage.ToggledTurn({ key }),
  onToggleGroup: (key) => ThreadViewMessage.ToggledGroup({ key }),
  onToggleItem: (key) => ThreadViewMessage.ToggledItem({ key }),
  onToggleMessage: (key) => ThreadViewMessage.ToggledMessage({ key }),
  onToggleWrap: (key) => ThreadViewMessage.ToggledWrap({ key }),
  onCopy: (key, text) => ThreadViewMessage.ClickedCopy({ key, text }),
  onOpenImages: (images, index) =>
    ThreadViewMessage.OpenedImages({
      images: images.map(({ entryId, index: at }) => ({ entryId, index: at })),
      index,
    }),
  onOpenUrlImage: (url, alt) => ThreadViewMessage.OpenedUrlImage({ url, alt }),
  onOpenThread: (threadId) =>
    ThreadViewMessage.OpenedThread({ threadId: ThreadId.make(threadId) }),
  resolveThread: (threadId) => threadLinkTargetOf(sidebar, threadId),
  onOpenAttachment: (attachmentId) =>
    ThreadViewMessage.ClickedAttachment({ attachmentId }),
  onOpenHtmlRender: (render) => ThreadViewMessage.OpenedHtmlRender({ render }),
  files: Option.map(folder, (root) => ({
    folder: { root, baseDir: "" },
    onOpen: (target: FileTarget) => ThreadViewMessage.OpenedFile({ target }),
  })),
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
            .attrs({ alt: `Image ${String(position + 1)}`, decoding: "async" })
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
    (line: ApprovalLine) =>
      ApprovalCardNoDeps(h, {
        key: line.approvalId,
        props: {
          threadId: line.approval.threadId,
          approvalId: line.approvalId,
          approval: line.approval,
        },
        onEmit: { Answered: () => ThreadViewMessage.Ignored() },
      }),
    (attachment: AttachmentRef) =>
      h.span
        .key(attachment.id)
        .class("image-frame flex size-full items-center justify-center")
        .children(
          h.img
            .attrs({ alt: attachment.name, decoding: "async" })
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
      })
  );

const offScreenSlots = (h: Html.H<ThreadViewMessage>) =>
  rowSlots(
    () => h.span.class("block size-full bg-surface-sunken"),
    (line: ApprovalLine) =>
      h.div
        .class("rounded-(--radius-medium) border border-stroke-1 p-(--space-4)")
        .children(approvalTitle(line.approval)),
    () => h.span.class("block size-full bg-surface-sunken"),
    (render: HtmlRenderRef) =>
      h.div.class("w-full").style({
        height: `${String(htmlRenderFrameHeight(render, HTML_RENDER_COLUMN_WIDTH, Option.none()))}px`,
      })
  );

const transcriptBody = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  model: ThreadViewModel,
  value: TranscriptState,
  detail: Option.Option<ThreadDetail>,
  folder: Option.Option<string>,
  sidebar: Option.Option<ShellSidebar>
) => {
  const { rows } = derive(detail, value, model, false);
  const matches = model.findOpen
    ? matchesFor(detail, Option.some(value), model, model.findQuery)
    : [];
  const activeMatch = Option.map(
    Option.fromUndefinedOr(matches[model.findIndex]),
    (match) => match.rowKey
  );
  const context = rowContext(props, model, activeMatch, folder, sidebar);
  const live = onScreenSlots(h, props);
  const quiet = offScreenSlots(h);

  return h.div.class("relative flex min-h-0 flex-1 flex-col").children(
    hasEarlier(value) &&
      h.div.class("flex justify-center py-(--space-2)").children(
        Button(
          h,
          {
            ...buttonDefaults<ThreadViewMessage>(),
            variant: "ghost",
            size: "small",
            isBusy: h.isRunning(LoadEarlierTranscript),
            onPress: Option.some(ThreadViewMessage.ClickedLoadEarlier()),
          },
          ["Load earlier"]
        )
      ),
    model.findOpen &&
      findBar(h, {
        listId: model.list.id,
        query: model.findQuery,
        index: model.findIndex,
        total: matches.length,
        focusToken: model.findFocus,
        onChange: (query) => ThreadViewMessage.ChangedFind({ query }),
        onStep: (step) => ThreadViewMessage.SteppedFind({ step }),
        onClose: ThreadViewMessage.ClosedFind(),
      }),
    rows.length === 0
      ? h.p
          .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
          .children("Nothing here yet.")
      : measuredList(h, model.list, {
          items: rows,
          itemToKey: (row) => row.key,
          itemToRevision: (row) => rowRevision(row, context),
          itemToView: (row) => timelineRowView(h, row, context, live),
          itemToOffScreenView: (row) => timelineRowView(h, row, context, quiet),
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
    rows.length > 0 && !isFollowingEnd(model.list) && scrollPill(h)
  );
};

const footerOf = (
  h: Html.H<ThreadViewMessage>,
  props: ThreadViewProps,
  thread: Option.Option<ThreadRecord>,
  history: ReadonlyArray<string>
) =>
  Option.match(thread, {
    onNone: () => null,
    onSome: (shown) =>
      shown.archived
        ? h.div
            .attr("data-slot", "read-only-bar")
            .class(
              "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 bg-surface-sunken px-(--space-4) py-(--space-3) text-ink-2",
              TYPE.ui
            )
            .children(
              Icon(h, "Lock", "small"),
              h.span
                .attr("role", "status")
                .class("min-w-0 flex-1 basis-56")
                .children(
                  Option.isSome(shown.lineage)
                    ? "This archived thread is read only."
                    : "This earlier project thread is read only. A fresh thread replaced it."
                ),
              Option.isNone(shown.lineage) &&
                MakeProjectThreadNoDeps(h, {
                  key: props.threadId,
                  props: {
                    projectId: shown.projectId,
                    threadId: props.threadId,
                  },
                })
            )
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
                    modeCeiling: shown.modeCeiling,
                    working:
                      shown.run.activity === "working" ||
                      shown.run.activity === "preparing",
                    stopRequested: shown.stopRequested,
                  }),
                  sendShortcut: props.sendShortcut,
                  followUp: props.followUp,
                  workspaceLabel: workspaceLabel(shown),
                  placeholder: "Write to this thread",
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
                },
              })
            ),
  });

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
    error: Option.none(),
    nowMs: 0,
    visibility: "showAll",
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
    renaming: Option.none(),
    autoLoadedAt: -1,
    file: Option.none(),
  }),
  update: {
    GotList: handleGotList,
    ClickedLoadEarlier: ($) =>
      $.run(
        LoadEarlierTranscript.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
        })
      ),
    AskedRefresh: ($) => $.evolve({ confirmingRefresh: true }),
    CancelledRefresh: ($) => $.evolve({ confirmingRefresh: false }),
    ConfirmedRefresh: handleConfirmedRefresh,
    MintedRefresh: handleMintedRefresh,
    Refreshed: ($, { threadId }) =>
      $.emit(ThreadViewEvents.Replaced({ threadId })),
    FailedRefresh: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedPanel: ($, { panel }) =>
      $.evolve({ file: Option.none() }).emit(
        ThreadViewEvents.ToggledPanel({
          panel: panel === $.props.panel ? "none" : panel,
        })
      ),
    OpenedFile: ($, { target }) =>
      $.props.panel === "none"
        ? $.evolve({ file: Option.some(target) })
        : $.evolve({ file: Option.some(target) }).emit(
            ThreadViewEvents.ToggledPanel({ panel: "none" })
          ),
    ClosedFile: ($) => $.evolve({ file: Option.none() }),
    OpenedThread: ($, { threadId }) =>
      $.emit(ThreadViewEvents.OpenedThread({ threadId })),
    Ticked: ($, { nowMs }) =>
      $.evolve({
        nowMs,
        outbox: prunedOutbox(
          $.model.outbox,
          transcriptOf($.queries.transcript)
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
    ChangedFind: handleChangedFind,
    SteppedFind: handleSteppedFind,
    ClosedFind: ($) =>
      $.evolve({ findOpen: false, findQuery: "", findIndex: 0 }),
    ChangedMenu: ($, { open }) => $.evolve({ menuOpen: open }),
    PickedMenu: handlePickedMenu,
    ClosedArchive: ($) => $.evolve({ confirmingArchive: false }),
    StartedRename: ($) =>
      canRenameThread($.props, threadOf($.queries.detail))
        ? startedRename($.model, threadOf($.queries.detail))
        : $.model,
    ChangedRename: ($, { title }) => $.evolve({ renaming: Option.some(title) }),
    SubmittedRename: handleSubmittedRename,
    CancelledRename: ($) => $.evolve({ renaming: Option.none() }),
    Renamed: ($) => $.evolve({ renaming: Option.none() }),
    FailedRename: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedScrollToEnd: ($) => $.evolve({ list: scrollToEnd($.model.list) }),
    JumpedTo: ($, { key }) =>
      $.evolve({ list: scrollToRow($.model.list, key) }),
    PressedEscape: handlePressedEscape,
    TypedToFocus: ($, { key }) =>
      $.run(FocusComposer.make({ key, threadId: $.props.threadId })),
    GotOutbox: handleGotOutbox,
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
    Ignored: ($) => $.model,
  },
  subscriptions: ($) => {
    const working = isWorking(threadOf($.queries.detail));

    return [
      clockTicks(working ? TICK_WORKING : TICK_IDLE),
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
    const descendantAsks = Option.match(detail, {
      onNone: (): ReadonlyArray<ApprovalLine> => [],
      onSome: (state) =>
        state.descendantRequests.filter(
          (line) =>
            line.approval.status === "pending" &&
            line.approval.route === "user" &&
            line.approval.threadId !== props.threadId
        ),
    });
    const goalMet = AsyncResult.isSuccess(h.queries.goal)
      ? Option.flatMap(h.queries.goal.value.state, (panel) =>
          panel.goal._tag === "Bound"
            ? Option.some(panel.tally.met)
            : Option.none()
        )
      : Option.none();
    const canRefresh = Option.exists(
      thread,
      (shown) =>
        Option.isNone(shown.lineage) &&
        !shown.archived &&
        shown.workspace._tag !== "ScratchDir"
    );
    const folder = threadFolderOf(thread, props.projectRoot);
    const transcriptState = transcriptOf(h.queries.transcript);
    const history = Option.match(transcriptState, {
      onNone: (): ReadonlyArray<string> => [],
      onSome: (state) => userPromptsOf(parsedOf(state.items)),
    });

    const header = threadHeader(h, {
      thread,
      panel: props.panel,
      goalMet,
      canRefresh,
      confirmingRefresh: model.confirmingRefresh,
      refreshing:
        h.isRunning(MintId) || h.isRunning(CairnUi.RefreshProjectThread),
      renaming: model.renaming,
      canRename: canRenameThread(props, thread),
      renameBusy: h.isRunning(CairnUi.RenameThread),
      threadId: props.threadId,
      confirmingArchive: model.confirmingArchive,
      onArchiveClosed: ThreadViewMessage.ClosedArchive(),
      menuOpen: model.menuOpen,
      visibility: model.visibility,
      onOpenThread: (threadId) => ThreadViewMessage.OpenedThread({ threadId }),
      onPanel: (panel) => ThreadViewMessage.ClickedPanel({ panel }),
      onAskRefresh: ThreadViewMessage.AskedRefresh(),
      onCancelRefresh: ThreadViewMessage.CancelledRefresh(),
      onConfirmRefresh: ThreadViewMessage.ConfirmedRefresh(),
      onStartRename: ThreadViewMessage.StartedRename(),
      onChangeRename: (title) => ThreadViewMessage.ChangedRename({ title }),
      onSubmitRename: ThreadViewMessage.SubmittedRename(),
      onCancelRename: ThreadViewMessage.CancelledRename(),
      onMenuOpen: (open) => ThreadViewMessage.ChangedMenu({ open }),
      onMenuPick: (value) => ThreadViewMessage.PickedMenu({ value }),
      onFind: ThreadViewMessage.OpenedFind(),
    });

    const parentBanner = Banner(h, {
      tone: "waiting",
      mark: Option.some("needs"),
      title:
        descendantAsks.length === 1
          ? "A subagent is asking you"
          : `${String(descendantAsks.length)} subagents are asking you`,
      detail: Option.none(),
      actions: descendantAsks.map((line) =>
        Button(
          h,
          {
            ...buttonDefaults<ThreadViewMessage>(),
            variant: "secondary",
            size: "small",
            onPress: Option.some(
              ThreadViewMessage.OpenedThread({
                threadId: line.approval.threadId,
              })
            ),
          },
          [approvalTitle(line.approval)]
        )
      ),
    });

    const runFailure = Option.flatMap(thread, (shown) =>
      shown.run.activity === "failed" ? shown.run.errorClass : Option.none()
    );

    const transcript = AsyncResult.match(h.queries.transcript, {
      onInitial: () =>
        h.p
          .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
          .children("Opening the transcript"),
      onFailure: () =>
        h.p
          .attr("role", "alert")
          .class("flex-1 px-(--space-4) py-(--space-6) text-tone-failed")
          .children("The transcript could not be opened."),
      onSuccess: ({ value }) =>
        transcriptBody(
          h,
          props,
          model,
          value,
          detail,
          folder,
          sidebarOf(h.queries.sidebar)
        ),
    });

    return h.div
      .attrs({ "data-slot": "thread-view", "data-thread": props.threadId })
      .class("flex min-h-0 min-w-0 flex-1")
      .children(
        h.section
          .key("thread-main")
          .attr("aria-label", "Thread")
          .class("flex min-h-0 min-w-0 flex-1 flex-col")
          .children(
            h.div.key("thread-header").class("contents").children(header),
            h.div
              .key("thread-parent-banner")
              .class("contents")
              .children(
                descendantAsks.length > 0 &&
                  h.div
                    .class("px-(--space-4) pt-(--space-2)")
                    .children(parentBanner)
              ),
            h.div
              .key("thread-transcript")
              .class("contents")
              .children(transcript),
            h.div
              .key("thread-run-failure")
              .class("contents")
              .children(
                Option.isSome(runFailure) &&
                  h.div.class("px-(--space-4) pb-(--space-2)").children(
                    Banner(h, {
                      tone: "failed",
                      mark: Option.none(),
                      title: "This thread's last run failed.",
                      detail: Option.some(runFailureText(runFailure.value)),
                      actions: [],
                    })
                  )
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
              .key("thread-footer")
              .class("contents")
              .children(footerOf(h, props, thread, history))
          ),
        h.div
          .key("thread-panel")
          .class("contents")
          .children(panelBody(h, props, model, folder)),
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
                }),
            })
          )
      );
  },
});
