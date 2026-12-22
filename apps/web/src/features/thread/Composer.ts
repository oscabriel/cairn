import type { AttachmentId } from "@cairn/domain/Ids";
import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  AttachmentRef,
  DEFAULT_PERMISSION_MODE,
  DEFAULT_WARN_PERCENT,
  ModelSpec,
  PermissionMode,
  Permissions,
} from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import type { SidebarFacts } from "@cairn/domain/views/ShellSidebarView";
import { UnavailableAttachment } from "@cairn/domain/wire/ThreadRequests";
import type { SlashCommand } from "@cairn/domain/wire/ThreadRequests";
import {
  Duration,
  Effect,
  Function,
  Match,
  Option,
  Schema,
  Stream,
} from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Menu as KitMenu } from "effect/ui/kit";

import {
  FollowUpBehaviour,
  SendShortcut,
} from "../../domain/ClientSettings.ts";
import {
  ComposerInbox,
  ComposerInsert,
  heroComposerScope,
  receivedDraft,
  threadComposerScope,
} from "../../domain/ComposerInbox.ts";
import {
  DraftStore,
  EMPTY_HELD,
  HeldDraft,
  heldKeyOf,
  heldOfKey,
  sameHeld,
  StashEntry,
  withStashed,
} from "../../domain/DraftStore.ts";
import {
  isSoftwareEnter,
  SoftwareKeyboard,
} from "../../domain/SoftwareKeyboard.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_WITHIN_RING,
  HIT_HEIGHT,
  HIT_TARGET,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import {
  MENU_POPUP_CLASS,
  MENU_POSITIONER_CLASS,
  menuItemClass,
} from "../../kit/Menu.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import {
  DraftAttachmentCheck,
  SlashCommandsQuery,
  SubmitTurn,
  VerifyDraftAttachments,
} from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import {
  CarryDraft,
  ClearDraft,
  MintId,
} from "../../queries/ClientCommands.ts";
import type { CommandScope } from "../../queries/CommandScope.ts";
import {
  PATH_SEARCH_LIMIT,
  PathSearchQuery,
} from "../../queries/FileQueries.ts";
import type { PathSearch } from "../../queries/FileQueries.ts";
import {
  commandFailureText,
  modeDescription,
  modeWord,
  PICKABLE_MODES,
  sendFailureText,
} from "../Describe.ts";
import {
  heldForGood,
  heldUntilRunEnds,
  isGone,
  MachinePlace,
  stoppingText,
} from "../machines/MachinePlace.ts";
import {
  ModelPickerNoDeps,
  NO_OPEN_REQUEST,
  OpenRequest,
  PickerPart,
} from "../models/ModelPicker.ts";
import {
  modelNeededText,
  resolveFallbackModel,
} from "../models/ModelResolution.ts";
import {
  isApplePlatform,
  isKeyPressed,
  keyTextOf,
  threadKeys,
} from "../shell/ThreadKeys.ts";
import {
  appCommandsOf,
  isRefreshableIn,
  ThreadViewCommand,
  threadViewCommandOf,
} from "./AppCommands.ts";
import type { AppCommand } from "./AppCommands.ts";
import {
  AttachmentQueue,
  ReleaseAttachments,
  StageAttachment,
  StagedFile,
  UploadAttachment,
  UploadStep,
} from "./AttachmentQueue.ts";
import {
  addedFiles,
  attachmentTray,
  DraftAttachment,
  failedAttachments,
  goneFailureText,
  heldFailureText,
  isBusy,
  isHeldBack,
  isRecoverable,
  leftOutNotice,
  reattachMarker,
  readyIds,
  readyRefs,
  restoredAttachment,
  uploadingNames,
  withFailedRetrying,
  withFailure,
  withProgress,
  withRecoverableRetrying,
  withRetrying,
  withStaged,
  withUnavailable,
  withUploaded,
} from "./AttachmentTray.ts";
import type { ComposerLook, FooterLayout } from "./ComposerFooter.ts";
import {
  collapsedPreview,
  ComposerCollapseSetting,
  ComposerLeaves,
  composerLookOf,
  ComposerWidths,
  footerControlsClass,
  footerLayoutOf,
  handPill,
  isCollapsed,
  isFolded,
  modeItemContent,
  moreMenu,
  workspaceLabel,
} from "./ComposerFooter.ts";
import {
  appliedPick,
  asksCompaction,
  CLOSED_MENU,
  ComposerMenuView,
  matchingItems,
  mentionMenuOf,
  mentionsOf,
  menuOptionId,
  menuRowCount,
  menuTakesPick,
  NO_MENTIONS,
  pickedAppCommand,
  wrappedIndex,
} from "./ComposerMenu.ts";
import type { ComposerMenu } from "./ComposerMenu.ts";
import {
  composerTriggerOf,
  draggedThreadOf,
  insertedAtCaret,
  mayListCommands,
  THREAD_DRAG_TYPE,
  threadMentionOf,
  withoutTrigger,
} from "./ComposerTrigger.ts";
import type { ComposerTrigger } from "./ComposerTrigger.ts";
import {
  dictatedInto,
  dictateButton,
  dictateWidthOf,
  dictationEvents,
  dictationNotes,
  dictationPill,
  dictationSupport,
  DictationEvent,
  DictationState,
  FinishDictation,
  hasInterim,
  IDLE_DICTATION,
  isListening,
  isSessionOf,
  startedDictation,
  withSession,
} from "./Dictation.ts";
import { WriteField } from "./FieldWrite.ts";
import type { ChordKeys } from "./LongPaste.ts";
import {
  insertedText,
  isPasteInlineChord,
  lengthNoticeOf,
  pastedFile,
  pastesAsFile,
} from "./LongPaste.ts";
import {
  isFromOtherBrain,
  STASH_BUSY_TEXT,
  STASH_ELSEWHERE_TEXT,
  STASH_GONE_TEXT,
  STASH_UNSENT_TEXT,
  StashDraft,
  stashEmptyText,
  stashMenu,
  UnstashDraft,
} from "./PromptStash.ts";
import {
  appliedEdit,
  indentLines,
  newlineEdit,
  outdentLines,
  TextEdit,
} from "./TextEditing.ts";
import type { TextSelection } from "./TextEditing.ts";

export const ComposerTarget = UiSchema.TaggedEnum({
  Thread: {
    threadId: ThreadId,
    model: Schema.Option(ModelSpec),
    permissions: Permissions,
    modes: Schema.Array(PermissionMode),
    working: Schema.Boolean,
    stopRequested: Schema.Boolean,
  },
  Hero: { projectId: ProjectId },
});

export type ComposerTarget = typeof ComposerTarget.Type;

export const ComposerMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { text: Schema.String, caret: Schema.Finite },
  PressedSend: {},
  MovedHighlight: { step: Schema.Finite },
  PickedMenuItem: { index: Schema.Finite },
  DismissedMenu: {},
  PickedMode: { value: Schema.String },
  PickedModel: { spec: Schema.Option(ModelSpec) },
  ClickedStop: {},
  MintedRequest: { requestId: Schema.String },
  MintedThread: { threadId: Schema.String },
  LaunchedThread: { threadId: ThreadId },
  SentTurn: { threadId: ThreadId },
  FailedSend: { reason: Schema.String },
  StampedModel: { requestId: Schema.String },
  SucceededChange: {},
  FailedChange: { reason: Schema.String },
  PressedSteer: {},
  RecalledHistory: { step: Schema.Finite },
  LoadedDraft: { held: HeldDraft },
  ChangedDraftElsewhere: { held: HeldDraft },
  ChangedFocus: { focused: Schema.Boolean },
  CameBackLive: {},
  PastedText: { text: Schema.String, file: Schema.instanceOf(File) },
  ArmedInlinePaste: { start: Schema.Finite, end: Schema.Finite },
  DisarmedInlinePaste: {},
  PressedStash: {},
  StashedDraft: { entry: StashEntry },
  FailedStash: { reason: Schema.String },
  ListedStash: { entries: Schema.Array(StashEntry) },
  ChangedStashMenu: { open: Schema.Boolean, byKey: Schema.Boolean },
  PickedStash: { id: Schema.String },
  UnstashedDraft: { entry: Schema.Option(StashEntry) },
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  EnteredDrag: {},
  LeftDrag: {},
  StagedAttachment: { localId: Schema.String, staged: StagedFile },
  RefusedAttachment: {
    localId: Schema.String,
    problem: Schema.String,
    retryable: Schema.Boolean,
  },
  SteppedUpload: { localId: Schema.String, step: UploadStep },
  ClickedRetryAttachment: { localId: Schema.String },
  ClickedRemoveAttachment: { localId: Schema.String },
  ShowedAttachmentImage: {},
  CheckedDraftAttachments: { checks: Schema.Array(DraftAttachmentCheck) },
  RefusedSendAttachments: { attachments: Schema.Array(UnavailableAttachment) },
  FoundProjectThread: { threadId: ThreadId },
  CarriedDraft: { threadId: ThreadId },
  ChangedKeyboard: { open: Schema.Boolean },
  PressedPickerKey: { part: PickerPart },
  ChangedModeMenu: { open: Schema.Boolean, byKey: Schema.Boolean },
  MeasuredWidth: { width: Schema.Finite },
  ChangedCollapseSetting: { collapsed: Schema.Boolean },
  LeftComposer: {},
  PickedMoreModel: {},
  PickedMoreStash: {},
  ReceivedInsert: { insert: ComposerInsert },
  EditedText: { edit: TextEdit },
  WroteField: { text: Schema.String, caret: Schema.Finite },
  DroppedThread: { threadId: ThreadId, label: Schema.String },
  FoundDictation: { supported: Schema.Boolean },
  PressedDictate: {},
  CancelledDictation: {},
  DismissedDictationNote: {},
  Dictated: { session: Schema.String, event: DictationEvent },
});

export type ComposerMessage = typeof ComposerMessage.Type;

export const OutboxState = Schema.Literals(["sending", "accepted", "failed"]);

export type OutboxState = typeof OutboxState.Type;

export const ComposerEvents = UiSchema.TaggedEnum({
  Launching: { threadId: ThreadId },
  Sent: { threadId: ThreadId, launched: Schema.Boolean },
  Outbox: {
    requestId: Schema.String,
    text: Schema.String,
    attachments: Schema.Array(AttachmentRef),
    steer: Schema.Boolean,
    state: OutboxState,
  },
  CarriedOver: { threadId: ThreadId },
  RanCommand: { command: ThreadViewCommand },
});

export const ComposerProps = Schema.Struct({
  brainId: BrainId,
  target: ComposerTarget,
  sendShortcut: SendShortcut,
  followUp: FollowUpBehaviour,
  workspaceLabel: Schema.String,
  place: Schema.optionalKey(MachinePlace),
  placeholder: Schema.String,
  history: Schema.Array(Schema.String),
});

export type ComposerProps = typeof ComposerProps.Type;

export const DismissedTrigger = Schema.Struct({
  start: Schema.Finite,
  token: Schema.String,
});

export type DismissedTrigger = typeof DismissedTrigger.Type;

export const ComposerModel = Schema.Struct({
  draft: Schema.String,
  caret: Schema.Finite,
  writing: Schema.Option(Schema.String),
  highlighted: Schema.Finite,
  dismissed: Schema.Option(DismissedTrigger),
  heroMode: PermissionMode,
  heroModel: Schema.Option(ModelSpec),
  error: Schema.Option(Schema.String),
  inFlight: Schema.Boolean,
  requestId: Schema.Option(Schema.String),
  launched: Schema.Option(ThreadId),
  steer: Schema.Boolean,
  historyIndex: Schema.Finite,
  stash: Schema.String,
  restored: Schema.Boolean,
  attachments: Schema.Array(DraftAttachment),
  nextAttachment: Schema.Finite,
  pendingSend: Schema.Option(Schema.Boolean),
  dragging: Schema.Boolean,
  keyboardOpen: Schema.Boolean,
  pickerRequest: OpenRequest,
  modeMenuOpen: Schema.Boolean,
  modeMenuByKey: Schema.Boolean,
  focused: Schema.Boolean,
  loaded: HeldDraft,
  inlinePaste: Schema.Option(
    Schema.Struct({ start: Schema.Finite, end: Schema.Finite })
  ),
  stashed: Schema.Array(StashEntry),
  stashMenuOpen: Schema.Boolean,
  stashMenuByKey: Schema.Boolean,
  stashNote: Schema.Option(Schema.String),
  width: Schema.Option(Schema.Finite),
  collapseSetting: Schema.Boolean,
  expanded: Schema.Boolean,
  dictation: DictationState,
});

export type ComposerModel = typeof ComposerModel.Type;

export const commandScopeOf = (target: ComposerTarget): CommandScope =>
  Match.valueTags(target, {
    Thread: ({ threadId }): CommandScope => ({ _tag: "Thread", threadId }),
    Hero: ({ projectId }): CommandScope => ({ _tag: "Project", projectId }),
  });

const dismissedOf = (
  draft: string,
  trigger: ComposerTrigger
): DismissedTrigger => ({
  start: trigger.start,
  token: draft.slice(trigger.start, trigger.end),
});

const isDismissed = (model: ComposerModel, trigger: ComposerTrigger) =>
  Option.exists(
    model.dismissed,
    (dismissed) =>
      dismissed.start === trigger.start &&
      dismissed.token === model.draft.slice(trigger.start, trigger.end)
  );

export const openTriggerOf = (
  model: ComposerModel
): Option.Option<ComposerTrigger> =>
  Option.filter(
    composerTriggerOf(model.draft, model.caret),
    (trigger) => !isDismissed(model, trigger)
  );

export const PATH_SEARCH_DEBOUNCE = Duration.millis(100);

const needsSidebar = (trigger: ComposerTrigger): boolean =>
  trigger.kind === "commands" ||
  (trigger.kind === "paths" && trigger.query !== "");

const ComposerDef = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
  queries: {
    settings: {
      query: CairnUi.SettingsView,
      args: () => ({ key: BRAIN_KEY }),
    },
    commands: {
      query: SlashCommandsQuery,
      args: ({ props, model }) =>
        mayListCommands(model.draft)
          ? { brainId: props.brainId, scope: commandScopeOf(props.target) }
          : undefined,
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: ({ model }) =>
        Option.exists(openTriggerOf(model), needsSidebar)
          ? { key: BRAIN_KEY }
          : undefined,
    },
    paths: {
      query: PathSearchQuery,
      args: ({ props, model }) => {
        const trigger = openTriggerOf(model);

        return Option.isSome(trigger) && trigger.value.kind === "paths"
          ? {
              brainId: props.brainId,
              scope: commandScopeOf(props.target),
              query: trigger.value.query,
              limit: PATH_SEARCH_LIMIT,
            }
          : undefined;
      },
      debounce: PATH_SEARCH_DEBOUNCE,
    },
  },
});

const MessageField = Html.ref("Composer.message", "textarea");

const HighlightedItem = Html.ref("Composer.highlightedItem", "button");

const NO_COMMANDS: ReadonlyArray<SlashCommand> = [];

export const CHOOSE_MODEL_LABEL = "Choose a model";

export const LOADING_MODELS_LABEL = "Loading models";

const SETTINGS_LOADING_TEXT =
  "The brain's model list has not loaded yet. Try again in a moment.";

interface ModelChoice {
  readonly chosen: Option.Option<ModelSpec>;
  readonly stamp: Option.Option<ModelSpec>;
  readonly loaded: boolean;
  readonly ready: boolean;
  readonly neededText: string;
}

const brainSettingsOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<BrainSettings> },
    unknown
  >
): Option.Option<BrainSettings> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

export const modelChoiceOf = (
  { target, place }: ComposerProps,
  heroModel: Option.Option<ModelSpec>,
  settings: Option.Option<BrainSettings>
): ModelChoice => {
  const fallback = Option.flatMap(settings, resolveFallbackModel);
  const named = target._tag === "Thread" ? target.model : heroModel;

  if (place !== undefined) {
    return {
      chosen: Option.none(),
      stamp: Option.none(),
      loaded: true,
      ready: true,
      neededText: "",
    };
  }

  return {
    ready: Option.isSome(Option.orElse(named, () => fallback)),
    chosen: Option.orElse(named, () => fallback),
    stamp:
      target._tag === "Thread" && Option.isNone(target.model)
        ? fallback
        : Option.none(),
    loaded: Option.isSome(settings),
    neededText: Option.match(settings, {
      onNone: () => SETTINGS_LOADING_TEXT,
      onSome: modelNeededText,
    }),
  };
};

interface MenuQueries {
  readonly commands: AsyncResult.AsyncResult<
    { readonly commands: ReadonlyArray<SlashCommand> },
    unknown
  >;
  readonly paths: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>;
  readonly sidebar: AsyncResult.AsyncResult<
    { readonly state: Option.Option<SidebarFacts> },
    unknown
  >;
}

const sidebarOf = (queries: MenuQueries): Option.Option<SidebarFacts> =>
  AsyncResult.isSuccess(queries.sidebar)
    ? queries.sidebar.value.state
    : Option.none();

const currentThreadOf = (target: ComposerTarget): Option.Option<ThreadId> =>
  target._tag === "Thread" ? Option.some(target.threadId) : Option.none();

const placeOfProps = ({ place }: ComposerProps): Option.Option<MachinePlace> =>
  Option.fromUndefinedOr(place);

export const heldNoteOf = (props: ComposerProps): Option.Option<string> => {
  const { target } = props;

  return Option.flatMap(placeOfProps(props), (place) => {
    if (target._tag !== "Thread") {
      return Option.none();
    }

    if (target.working) {
      return Option.some(
        target.stopRequested ? stoppingText(place) : heldUntilRunEnds(place)
      );
    }

    return isGone(place) ? Option.some(heldForGood(place)) : Option.none();
  });
};

const heldNote = (
  h: Html.H<ComposerMessage>,
  held: Option.Option<string>,
  collapsed: boolean
) =>
  Option.isSome(held) &&
  !collapsed &&
  h.p
    .attrs({ role: "status", "data-slot": "hand-holds" })
    .class("w-full px-2 pt-1 text-ink-2 [overflow-wrap:anywhere]", TYPE.small)
    .children(held.value);

const placePill = (
  h: Html.H<ComposerMessage>,
  layout: FooterLayout,
  place: Option.Option<MachinePlace>,
  label: string
) =>
  Option.match(place, {
    onNone: () => workspaceLabel(h, layout, label),
    onSome: (shown) => handPill(h, layout, shown),
  });

const footerLayoutFor = (
  model: ComposerModel,
  facts: {
    readonly working: boolean;
    readonly held: boolean;
    readonly onHand: boolean;
  }
): FooterLayout =>
  footerLayoutOf({
    width: Option.map(
      model.width,
      (width) => width - dictateWidthOf(model.dictation)
    ),
    showsFollowUps: facts.working && hasWords(model) && !facts.held,
    showsStash: model.stashed.length > 0,
    onHand: facts.onHand,
  });

const offeredAppCommands = (
  { target, place }: ComposerProps,
  queries: MenuQueries
): ReadonlyArray<AppCommand> =>
  appCommandsOf({
    picksModel: place === undefined,
    inThread: target._tag === "Thread",
    working:
      target._tag === "Thread" && target.working && !target.stopRequested,
    refreshable:
      target._tag === "Thread" &&
      isRefreshableIn(sidebarOf(queries), target.threadId),
  });

const menuOf = (
  props: ComposerProps,
  model: ComposerModel,
  queries: MenuQueries
): ComposerMenu =>
  Option.match(openTriggerOf(model), {
    onNone: () => CLOSED_MENU,
    onSome: (trigger): ComposerMenu => {
      if (trigger.kind === "paths") {
        return mentionMenuOf(
          trigger,
          queries.paths,
          Option.match(sidebarOf(queries), {
            onNone: () => NO_MENTIONS,
            onSome: (facts) =>
              mentionsOf(facts, trigger.query, currentThreadOf(props.target)),
          })
        );
      }

      const items = matchingItems(
        offeredAppCommands(props, queries),
        listedCommands(queries.commands),
        trigger
      );

      return items.length > 0
        ? { _tag: "Commands", trigger, items }
        : CLOSED_MENU;
    },
  });

const submitted = (
  brainId: BrainId,
  threadId: ThreadId,
  text: string,
  attachments: ReadonlyArray<AttachmentId>,
  requestId: string,
  steer: boolean
) =>
  SubmitTurn.make({
    brainId,
    threadId,
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    requestId: RequestId.make(requestId),
    ...(steer ? { mode: "steer" as const } : {}),
  }).pipe(
    Command.match({
      onSuccess: () => ComposerMessage.SentTurn({ threadId }),
      onFailure: (failure) =>
        failure._tag === "AttachmentsUnavailable"
          ? ComposerMessage.RefusedSendAttachments({
              attachments: failure.attachments,
            })
          : ComposerMessage.FailedSend({ reason: sendFailureText(failure) }),
    })
  );

export const composerScope = (target: ComposerTarget): string =>
  Match.valueTags(target, {
    Thread: ({ threadId }) => threadComposerScope(threadId),
    Hero: ({ projectId }) => heroComposerScope(projectId),
  });

const mintThread = () =>
  MintId.make({ prefix: "thread" }).pipe(
    Command.map((threadId) => ComposerMessage.MintedThread({ threadId }))
  );

const stamped = (threadId: ThreadId, spec: ModelSpec, requestId: string) =>
  CairnUi.SetModel.make({ input: { threadId, model: spec } }).pipe(
    Command.match({
      onSuccess: () => ComposerMessage.StampedModel({ requestId }),
      onFailure: (failure) =>
        ComposerMessage.FailedSend({ reason: commandFailureText(failure) }),
    })
  );

const nextStep = (
  props: ComposerProps,
  model: ComposerModel,
  requestId: string,
  choice: ModelChoice
) => {
  const text = model.draft.trim();

  return Match.valueTags(props.target, {
    Thread: ({ threadId }) =>
      Option.match(choice.stamp, {
        onSome: (spec) => stamped(threadId, spec, requestId),
        onNone: () =>
          submitted(
            props.brainId,
            threadId,
            text,
            readyIds(model.attachments),
            requestId,
            model.steer
          ),
      }),
    Hero: () =>
      Option.match(model.launched, {
        onSome: (threadId) =>
          submitted(
            props.brainId,
            threadId,
            text,
            readyIds(model.attachments),
            requestId,
            false
          ),
        onNone: mintThread,
      }),
  });
};

const outboxOf = (
  props: ComposerProps,
  model: ComposerModel,
  requestId: string,
  state: OutboxState
): ReadonlyArray<typeof ComposerEvents.Type> =>
  props.target._tag === "Thread" &&
  !asksCompaction(model.draft, model.attachments.length)
    ? [
        ComposerEvents.Outbox({
          requestId,
          text: model.draft.trim(),
          attachments: readyRefs(model.attachments),
          steer: model.steer,
          state,
        }),
      ]
    : [];

const choiceNow = ($: {
  readonly props: ComposerProps;
  readonly model: ComposerModel;
  readonly queries: {
    readonly settings: AsyncResult.AsyncResult<
      { readonly state: Option.Option<BrainSettings> },
      unknown
    >;
  };
}): ModelChoice =>
  modelChoiceOf(
    $.props,
    $.model.heroModel,
    brainSettingsOf($.queries.settings)
  );

const proceed = ComposerDef.update("MintedRequest", ($, { requestId }) =>
  $.evolve({ requestId: Option.some(requestId) })
    .emit(...outboxOf($.props, $.model, requestId, "sending"))
    .run(nextStep($.props, $.model, requestId, choiceNow($)))
);

const handleStamped = ComposerDef.update("StampedModel", ($, { requestId }) => {
  const { target } = $.props;

  if (target._tag !== "Thread" || !$.model.inFlight) {
    return $.model;
  }

  return $.run(
    submitted(
      $.props.brainId,
      target.threadId,
      $.model.draft.trim(),
      readyIds($.model.attachments),
      requestId,
      $.model.steer
    )
  );
});

const mintRequest = () =>
  MintId.make({ prefix: "msg" }).pipe(
    Command.map((requestId) => ComposerMessage.MintedRequest({ requestId }))
  );

const uploadOf = (brainId: BrainId, localId: string) =>
  UploadAttachment.make({ brainId, localId }).pipe(
    Command.match({
      onSuccess: (step) => ComposerMessage.SteppedUpload({ localId, step }),
      onFailure: (refused) =>
        ComposerMessage.RefusedAttachment({
          localId,
          problem: refused.message,
          retryable: refused.retryable,
        }),
    })
  );

type SendCommand =
  | ReturnType<typeof nextStep>
  | ReturnType<typeof mintRequest>
  | ReturnType<typeof uploadOf>;

interface SendPlan {
  readonly model: ComposerModel;
  readonly events: ReadonlyArray<typeof ComposerEvents.Type>;
  readonly commands: ReadonlyArray<SendCommand>;
}

const hasContent = (model: ComposerModel): boolean =>
  model.draft.trim() !== "" || model.attachments.length > 0;

const hasWords = (model: ComposerModel): boolean =>
  hasContent(model) || hasInterim(model.dictation);

const canStash = (model: ComposerModel): boolean =>
  !model.inFlight && hasContent(model);

const sendPlan = (
  props: ComposerProps,
  model: ComposerModel,
  steer: boolean,
  choice: ModelChoice
): SendPlan => {
  if (!hasContent(model) || model.inFlight) {
    return { model, events: [], commands: [] };
  }

  if (!choice.ready) {
    return {
      model: {
        ...model,
        pendingSend: Option.none(),
        error: Option.some(choice.neededText),
      },
      events: [],
      commands: [],
    };
  }

  const kept = model.attachments.filter(isHeldBack);

  if (kept.length > 0) {
    return {
      model: {
        ...model,
        pendingSend: Option.none(),
        error: Option.some(heldFailureText(kept)),
      },
      events: [],
      commands: [],
    };
  }

  const retried = model.attachments.filter((held) => held.status === "failed");

  if (retried.length > 0 || model.attachments.some(isBusy)) {
    return {
      model: {
        ...model,
        error: Option.none(),
        pendingSend: Option.some(steer),
        attachments: withFailedRetrying(model.attachments),
      },
      events: [],
      commands: retried.map((failed) =>
        uploadOf(props.brainId, failed.localId)
      ),
    };
  }

  const evolved: ComposerModel = {
    ...model,
    error: Option.none(),
    inFlight: true,
    steer,
    pendingSend: Option.none(),
  };

  return Option.match(model.requestId, {
    onSome: (requestId) => ({
      model: evolved,
      events: outboxOf(props, evolved, requestId, "sending"),
      commands: [nextStep(props, evolved, requestId, choice)],
    }),
    onNone: () => ({ model: evolved, events: [], commands: [mintRequest()] }),
  });
};

const settledPlan = (
  props: ComposerProps,
  model: ComposerModel,
  choice: ModelChoice
): SendPlan => {
  if (Option.isNone(model.pendingSend) || model.attachments.some(isBusy)) {
    return { model, events: [], commands: [] };
  }

  const failed = failedAttachments(model.attachments);

  if (failed.length > 0) {
    return {
      model: {
        ...model,
        pendingSend: Option.none(),
        error: Option.some(heldFailureText(failed)),
      },
      events: [],
      commands: [],
    };
  }

  return sendPlan(
    props,
    { ...model, pendingSend: Option.none() },
    model.pendingSend.value,
    choice
  );
};

const sendAs = (steer: boolean) =>
  ComposerDef.update(($) => {
    const listening = $.model.dictation.session;

    if (Option.isSome(listening)) {
      const finishing = $.evolve({
        dictation: withSession($.model.dictation, () => ({
          finishing: true,
          sendAfter: Option.some(steer),
        })),
      });

      return listening.value.finishing
        ? finishing
        : finishing.run(finishDictation(listening.value.id));
    }

    if (Option.isSome(heldNoteOf($.props))) {
      return $.model;
    }

    const plan = sendPlan($.props, $.model, steer, choiceNow($));

    return $.set(plan.model)
      .emit(...plan.events)
      .run(...plan.commands);
  });

const handleMinted = ComposerDef.update("MintedThread", ($, { threadId }) => {
  const { target } = $.props;

  if (target._tag !== "Hero") {
    return $.model;
  }

  const minted = ThreadId.make(threadId);
  const choice = choiceNow($);

  if (Option.isNone(choice.chosen)) {
    return $.evolve({
      error: Option.some(choice.neededText),
      inFlight: false,
    });
  }

  return $.emit(ComposerEvents.Launching({ threadId: minted })).run(
    CairnUi.LaunchProjectThread.make({
      input: {
        projectId: target.projectId,
        threadId: minted,
        launch: {
          title: Option.none(),
          model: choice.chosen,
          workspace: {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          },
          modeCeiling: DEFAULT_PERMISSION_MODE,
          permissions: { mode: $.model.heroMode, allow: [] },
          budget: {
            maxListMicros: Option.none(),
            maxTokens: Option.none(),
            warnPercent: DEFAULT_WARN_PERCENT,
          },
        },
      },
    }).pipe(
      Command.match({
        onSuccess: () => ComposerMessage.LaunchedThread({ threadId: minted }),
        onFailure: (failure) =>
          failure._tag === "Rejected" &&
          failure.rejection._tag === "ProjectThreadConflict" &&
          Option.isSome(failure.rejection.current)
            ? ComposerMessage.FoundProjectThread({
                threadId: failure.rejection.current.value,
              })
            : ComposerMessage.FailedSend({
                reason: commandFailureText(failure),
              }),
      })
    )
  );
});

const handleLaunched = ComposerDef.update(
  "LaunchedThread",
  ($, { threadId }) => {
    const next = $.evolve({ launched: Option.some(threadId) });

    return Option.match($.model.requestId, {
      onNone: () => next.evolve({ inFlight: false }),
      onSome: (requestId) =>
        next.run(
          submitted(
            $.props.brainId,
            threadId,
            $.model.draft.trim(),
            readyIds($.model.attachments),
            requestId,
            false
          )
        ),
    });
  }
);

const handleSent = ComposerDef.update("SentTurn", ($, { threadId }) =>
  $.evolve({
    draft: "",
    steer: false,
    historyIndex: -1,
    stash: "",
    inFlight: false,
    requestId: Option.none(),
    launched: Option.none(),
    attachments: [],
    pendingSend: Option.none(),
    stashNote: Option.none(),
  })
    .emit(
      ...Option.match($.model.requestId, {
        onNone: () => [],
        onSome: (requestId) =>
          outboxOf($.props, $.model, requestId, "accepted"),
      }),
      ComposerEvents.Sent({
        threadId,
        launched: $.props.target._tag === "Hero",
      })
    )
    .run(
      ClearDraft.make({ scope: composerScope($.props.target) }),
      ...released($.model.attachments)
    )
);

const handleFailedSend = ComposerDef.update("FailedSend", ($, { reason }) => {
  const next = $.evolve({ error: Option.some(reason), inFlight: false });

  return Option.match($.model.requestId, {
    onNone: () => next,
    onSome: (requestId) =>
      next.emit(...outboxOf($.props, $.model, requestId, "failed")),
  });
});

const released = (attachments: ReadonlyArray<DraftAttachment>) =>
  attachments.length === 0
    ? []
    : [
        ReleaseAttachments.make({
          localIds: attachments.map((held) => held.localId),
        }),
      ];

const stagedOf = (localId: string, file: File) =>
  StageAttachment.make({ localId, file }).pipe(
    Command.match({
      onSuccess: (staged) =>
        ComposerMessage.StagedAttachment({ localId, staged }),
      onFailure: (refused) =>
        ComposerMessage.RefusedAttachment({
          localId,
          problem: refused.message,
          retryable: refused.retryable,
        }),
    })
  );

const discarded = (attachmentId: AttachmentId) =>
  CairnUi.DiscardAttachment.make({ input: { attachmentId } }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: () => Component.noop,
    })
  );

interface AddedPlan {
  readonly model: ComposerModel;
  readonly commands: ReadonlyArray<ReturnType<typeof stagedOf>>;
}

const noFilesOn = ({ title }: MachinePlace): string =>
  `This thread runs on ${title}, which takes text only. The files were not added.`;

const addedPlan = (
  props: ComposerProps,
  model: ComposerModel,
  files: ReadonlyArray<File>
): AddedPlan => {
  if (files.length === 0 || model.inFlight) {
    return { model: { ...model, dragging: false }, commands: [] };
  }

  if (props.place !== undefined) {
    return {
      model: {
        ...model,
        dragging: false,
        error: Option.some(noFilesOn(props.place)),
      },
      commands: [],
    };
  }

  const added = addedFiles(
    composerScope(props.target),
    model.attachments,
    files,
    model.nextAttachment
  );

  return {
    model: {
      ...model,
      attachments: added.attachments,
      nextAttachment: added.next,
      dragging: false,
      requestId: Option.none(),
      error:
        added.left.length > 0
          ? Option.some(leftOutNotice(added.left))
          : Option.none(),
    },
    commands: added.staged.map(({ file, localId }) => stagedOf(localId, file)),
  };
};

const handleAddedFiles = ComposerDef.update("AddedFiles", ($, { files }) => {
  const plan = addedPlan($.props, $.model, files);

  return $.set(plan.model).run(...plan.commands);
});

const handlePastedText = ComposerDef.update("PastedText", ($, { text, file }) =>
  Option.match($.model.inlinePaste, {
    onSome: (selection) => {
      const inserted = insertedText($.model.draft, selection, text);

      return $.evolve({
        draft: inserted.text,
        caret: inserted.caret,
        inlinePaste: Option.none(),
        historyIndex: -1,
        requestId: $.model.inFlight ? $.model.requestId : Option.none(),
      }).run(
        HtmlCommand.select(MessageField, () => Component.noop, {
          start: inserted.caret,
        })
      );
    },
    onNone: () => {
      const plan = addedPlan($.props, $.model, [file]);

      return $.set(plan.model).run(...plan.commands);
    },
  })
);

const handleStaged = ComposerDef.update(
  "StagedAttachment",
  ($, { localId, staged }) =>
    $.model.attachments.some((held) => held.localId === localId)
      ? $.evolve({
          attachments: withStaged($.model.attachments, localId, staged),
        }).run(uploadOf($.props.brainId, localId))
      : $.run(ReleaseAttachments.make({ localIds: [localId] }))
);

const handleStepped = ComposerDef.update(
  "SteppedUpload",
  ($, { localId, step }) => {
    if (step._tag === "Progressed") {
      return $.evolve({
        attachments: withProgress($.model.attachments, localId, step.fraction),
      });
    }

    const plan = settledPlan(
      $.props,
      {
        ...$.model,
        attachments: withUploaded(
          $.model.attachments,
          localId,
          step.attachment
        ),
      },
      choiceNow($)
    );

    return $.set(plan.model)
      .emit(...plan.events)
      .run(...plan.commands);
  }
);

const handleRefusedAttachment = ComposerDef.update(
  "RefusedAttachment",
  ($, { localId, problem, retryable }) => {
    const plan = settledPlan(
      $.props,
      {
        ...$.model,
        attachments: withFailure(
          $.model.attachments,
          localId,
          problem,
          retryable
        ),
      },
      choiceNow($)
    );

    return $.set(plan.model)
      .emit(...plan.events)
      .run(...plan.commands);
  }
);

const handleRetryAttachment = ComposerDef.update(
  "ClickedRetryAttachment",
  ($, { localId }) =>
    $.model.attachments.some(
      (held) =>
        held.localId === localId && held.status === "failed" && held.retryable
    )
      ? $.evolve({
          attachments: withRetrying($.model.attachments, localId),
          error: Option.none(),
        }).run(uploadOf($.props.brainId, localId))
      : $.model
);

const handleRemoveAttachment = ComposerDef.update(
  "ClickedRemoveAttachment",
  ($, { localId }) => {
    const removed = $.model.attachments.find(
      (held) => held.localId === localId
    );

    if (removed === undefined || $.model.inFlight) {
      return $.model;
    }

    const plan = settledPlan(
      $.props,
      {
        ...$.model,
        attachments: $.model.attachments.filter(
          (held) => held.localId !== localId
        ),
        requestId: Option.none(),
        error: Option.none(),
      },
      choiceNow($)
    );

    return $.set(plan.model)
      .emit(...plan.events)
      .run(
        Command.interrupt(UploadAttachment, { localId }),
        ReleaseAttachments.make({ localIds: [localId] }),
        ...Option.toArray(Option.map(removed.ref, (ref) => discarded(ref.id))),
        ...plan.commands
      );
  }
);

export const heldOf = (model: ComposerModel): HeldDraft => ({
  draft: { text: model.draft, attachments: readyRefs(model.attachments) },
  uploading: uploadingNames(model.attachments),
});

interface Restoring {
  readonly attachments: ReadonlyArray<DraftAttachment>;
  readonly next: number;
}

const restoringOf = (
  scope: string,
  next: number,
  held: HeldDraft
): Restoring => {
  const refs = held.draft.attachments.map((ref, index) =>
    restoredAttachment(scope, next + index, ref)
  );
  const markers = held.uploading.map((name, index) =>
    reattachMarker(scope, next + refs.length + index, name)
  );

  return {
    attachments: [...refs, ...markers],
    next: next + refs.length + markers.length,
  };
};

const verifying = (brainId: BrainId, refs: ReadonlyArray<AttachmentRef>) =>
  refs.length === 0
    ? []
    : [
        VerifyDraftAttachments.make({
          brainId,
          attachments: refs.map((ref) => ref.id),
        }).pipe(
          Command.map((checks) =>
            ComposerMessage.CheckedDraftAttachments({ checks })
          )
        ),
      ];

const handleLoadedDraft = ComposerDef.update("LoadedDraft", ($, { held }) => {
  if (
    $.model.restored ||
    $.model.draft !== "" ||
    $.model.attachments.length > 0
  ) {
    return $.evolve({ restored: true });
  }

  const restoring = restoringOf(
    composerScope($.props.target),
    $.model.nextAttachment,
    held
  );

  return $.evolve({
    draft: held.draft.text,
    caret: held.draft.text.length,
    restored: true,
    attachments: restoring.attachments,
    nextAttachment: restoring.next,
    loaded: held,
  }).run(...verifying($.props.brainId, held.draft.attachments));
});

export const takesDraftFromElsewhere = (
  model: ComposerModel,
  held: HeldDraft
): boolean => {
  const current = heldOf(model);

  return (
    model.restored &&
    !model.inFlight &&
    Option.isNone(model.requestId) &&
    !model.attachments.some(isBusy) &&
    !sameHeld(current, held) &&
    (!model.focused || sameHeld(current, model.loaded))
  );
};

interface TakenTray {
  readonly attachments: ReadonlyArray<DraftAttachment>;
  readonly next: number;
  readonly added: ReadonlyArray<AttachmentRef>;
  readonly dropped: ReadonlyArray<DraftAttachment>;
}

const takenTray = (
  scope: string,
  model: ComposerModel,
  held: HeldDraft
): TakenTray => {
  const ready = new Map(
    model.attachments.flatMap((item) =>
      item.status === "ready"
        ? Option.toArray(Option.map(item.ref, (ref) => [ref.id, item] as const))
        : []
    )
  );
  const markers = new Map(
    model.attachments
      .filter((item) => item.status === "reattach")
      .map((item) => [item.name, item] as const)
  );
  const attachments: Array<DraftAttachment> = [];
  const added: Array<AttachmentRef> = [];
  let next = model.nextAttachment;

  for (const ref of held.draft.attachments) {
    const kept = ready.get(ref.id);

    if (kept === undefined) {
      attachments.push(restoredAttachment(scope, next, ref));
      added.push(ref);
      next += 1;
    } else {
      attachments.push(kept);
    }
  }

  for (const name of held.uploading) {
    const kept = markers.get(name);
    markers.delete(name);

    if (kept === undefined) {
      attachments.push(reattachMarker(scope, next, name));
      next += 1;
    } else {
      attachments.push(kept);
    }
  }

  return {
    attachments,
    next,
    added,
    dropped: model.attachments.filter((item) => !attachments.includes(item)),
  };
};

const handleChangedElsewhere = ComposerDef.update(
  "ChangedDraftElsewhere",
  ($, { held }) => {
    if (!takesDraftFromElsewhere($.model, held)) {
      return $.model;
    }

    const taken = takenTray(composerScope($.props.target), $.model, held);

    return $.evolve({
      draft: held.draft.text,
      caret: held.draft.text.length,
      attachments: taken.attachments,
      nextAttachment: taken.next,
      loaded: held,
      historyIndex: -1,
      requestId: Option.none(),
      pendingSend: Option.none(),
      error: Option.none(),
      stashNote: Option.none(),
    }).run(
      ...released(taken.dropped),
      ...verifying($.props.brainId, taken.added)
    );
  }
);

const handleCameBackLive = ComposerDef.update("CameBackLive", ($) => {
  const recovering = $.model.attachments.filter(isRecoverable);

  if (recovering.length === 0) {
    return $.model;
  }

  return $.evolve({
    attachments: withRecoverableRetrying($.model.attachments),
    error: Option.none(),
  }).run(...recovering.map((held) => uploadOf($.props.brainId, held.localId)));
});

const stashHandler = (message: "PressedStash" | "PickedMoreStash") =>
  ComposerDef.update(message, ($) => {
    if (!canStash($.model)) {
      return $.evolve({ modeMenuOpen: false });
    }

    if ($.model.attachments.some(isBusy)) {
      return $.evolve({
        modeMenuOpen: false,
        stashNote: Option.some(STASH_BUSY_TEXT),
      });
    }

    if ($.model.attachments.some((held) => held.status !== "ready")) {
      return $.evolve({
        modeMenuOpen: false,
        stashNote: Option.some(STASH_UNSENT_TEXT),
      });
    }

    return $.evolve({ modeMenuOpen: false, stashNote: Option.none() }).run(
      StashDraft.make({
        scope: composerScope($.props.target),
        brainId: $.props.brainId,
        draft: {
          text: $.model.draft,
          attachments: readyRefs($.model.attachments),
        },
      }).pipe(
        Command.match({
          onSuccess: (entry) => ComposerMessage.StashedDraft({ entry }),
          onFailure: (failed) =>
            ComposerMessage.FailedStash({ reason: failed.message }),
        })
      )
    );
  });

const handleStashed = ComposerDef.update("StashedDraft", ($, { entry }) =>
  $.model.draft !== entry.text || $.model.inFlight
    ? $.model
    : $.evolve({
        draft: "",
        caret: 0,
        attachments: [],
        historyIndex: -1,
        requestId: Option.none(),
        pendingSend: Option.none(),
        error: Option.none(),
        stashed: [
          entry,
          ...$.model.stashed.filter((held) => held.id !== entry.id),
        ],
      }).run(...released($.model.attachments))
);

const dictationKeyText = (): Option.Option<string> =>
  keyTextOf("dictation", isApplePlatform(globalThis.navigator.userAgent));

const stashKeyText = (): Option.Option<string> =>
  keyTextOf("stash-prompt", isApplePlatform(globalThis.navigator.userAgent));

const handleStashMenu = ComposerDef.update(
  "ChangedStashMenu",
  ($, { open, byKey }) =>
    open && $.model.stashed.length === 0
      ? $.evolve({
          stashMenuOpen: false,
          stashNote: byKey
            ? Option.some(stashEmptyText(stashKeyText()))
            : Option.none(),
        })
      : $.evolve({
          stashMenuOpen: open,
          stashMenuByKey: open && byKey,
          stashNote: open ? Option.none() : $.model.stashNote,
        })
);

const handlePickedStash = ComposerDef.update("PickedStash", ($, { id }) => {
  if (
    $.model.stashed.some(
      (entry) => entry.id === id && isFromOtherBrain(entry, $.props.brainId)
    )
  ) {
    return $.evolve({
      stashMenuOpen: false,
      stashNote: Option.some(STASH_ELSEWHERE_TEXT),
    });
  }

  return $.evolve({ stashMenuOpen: false }).run(
    UnstashDraft.make({
      id,
      scope: composerScope($.props.target),
      held: heldOf($.model),
    }).pipe(
      Command.match({
        onSuccess: (entry) => ComposerMessage.UnstashedDraft({ entry }),
        onFailure: (failed) =>
          ComposerMessage.FailedStash({ reason: failed.message }),
      })
    )
  );
});

const handleUnstashed = ComposerDef.update("UnstashedDraft", ($, { entry }) => {
  if (Option.isNone(entry)) {
    return $.evolve({ stashNote: Option.some(STASH_GONE_TEXT) });
  }

  const current = {
    text: $.model.draft,
    attachments: readyRefs($.model.attachments),
  };
  const joined = withStashed(current, entry.value);
  const known = new Set(current.attachments.map((ref) => ref.id));
  const added = joined.attachments.filter((ref) => !known.has(ref.id));
  const restoring = restoringOf(
    composerScope($.props.target),
    $.model.nextAttachment,
    { draft: { text: "", attachments: added }, uploading: [] }
  );
  return $.evolve({
    draft: joined.text,
    caret: joined.text.length,
    attachments: [...$.model.attachments, ...restoring.attachments],
    nextAttachment: restoring.next,
    historyIndex: -1,
    requestId: $.model.inFlight ? $.model.requestId : Option.none(),
    stashNote: Option.none(),
    stashed: $.model.stashed.filter((held) => held.id !== entry.value.id),
  }).run(
    HtmlCommand.focus(MessageField, () => Component.noop),
    ...verifying($.props.brainId, added)
  );
});

const handleReceivedInsert = ComposerDef.update(
  "ReceivedInsert",
  ($, { insert }) => {
    const current = {
      text: Option.getOrElse($.model.writing, () => $.model.draft),
      attachments: readyRefs($.model.attachments),
    };
    const received = receivedDraft(current, insert);
    const known = new Set(current.attachments.map((ref) => ref.id));
    const added = received.attachments.filter((ref) => !known.has(ref.id));
    const restoring = restoringOf(
      composerScope($.props.target),
      $.model.nextAttachment,
      { draft: { text: "", attachments: added }, uploading: [] }
    );
    const plan = addedPlan(
      $.props,
      {
        ...$.model,
        writing: Option.some(received.text),
        attachments: [...$.model.attachments, ...restoring.attachments],
        nextAttachment: restoring.next,
        historyIndex: -1,
        requestId: Option.none(),
        stashNote: Option.none(),
      },
      insert.files
    );

    return $.set(plan.model).run(
      HtmlCommand.focus(MessageField, () => Component.noop),
      writeField(current.text, received.text, {
        start: received.text.length,
        end: received.text.length,
      }),
      ...verifying($.props.brainId, added),
      ...plan.commands
    );
  }
);

const handleChecked = ComposerDef.update(
  "CheckedDraftAttachments",
  ($, { checks }) => {
    const gone = new Set(
      checks.filter((check) => !check.kept).map((check) => check.attachmentId)
    );

    if (gone.size === 0) {
      return $.model;
    }

    const dropped = $.model.attachments.filter((held) =>
      Option.exists(held.ref, (ref) => gone.has(ref.id))
    );

    return $.evolve({
      attachments: $.model.attachments.filter(
        (held) => !dropped.includes(held)
      ),
      error: Option.some(
        `${dropped.map((held) => held.name).join(", ")} ${dropped.length === 1 ? "is" : "are"} no longer on the brain, so ${dropped.length === 1 ? "it was" : "they were"} taken off this draft.`
      ),
    });
  }
);

const handleRefusedSend = ComposerDef.update(
  "RefusedSendAttachments",
  ($, { attachments }) => {
    const gone = new Set(attachments.map((entry) => entry.attachmentId));
    const names = $.model.attachments
      .filter((held) => Option.exists(held.ref, (ref) => gone.has(ref.id)))
      .map((held) => held.name);
    const next = $.evolve({
      attachments: withUnavailable($.model.attachments, attachments),
      error: Option.some(goneFailureText(names)),
      inFlight: false,
    });

    return Option.match($.model.requestId, {
      onNone: () => next,
      onSome: (requestId) =>
        next.emit(...outboxOf($.props, $.model, requestId, "failed")),
    });
  }
);

const handleFoundProjectThread = ComposerDef.update(
  "FoundProjectThread",
  ($, { threadId }) =>
    $.run(
      CarryDraft.make({
        from: composerScope($.props.target),
        to: threadId,
        draft: {
          text: $.model.draft,
          attachments: readyRefs($.model.attachments),
        },
      }).pipe(Command.map(() => ComposerMessage.CarriedDraft({ threadId })))
    )
);

const handleCarriedDraft = ComposerDef.update(
  "CarriedDraft",
  ($, { threadId }) =>
    $.evolve({
      draft: "",
      attachments: [],
      inFlight: false,
      requestId: Option.none(),
      launched: Option.none(),
      pendingSend: Option.none(),
    })
      .emit(ComposerEvents.CarriedOver({ threadId }))
      .run(...released($.model.attachments))
);

const decodeMode = Schema.decodeUnknownOption(PermissionMode);

const handleMode = ComposerDef.update("PickedMode", ($, { value }) => {
  const picked = decodeMode(value);

  if (Option.isNone(picked)) {
    return $.model;
  }

  const { target } = $.props;

  if (target._tag === "Hero") {
    return $.evolve({ heroMode: picked.value, modeMenuOpen: false });
  }

  return $.evolve({ error: Option.none(), modeMenuOpen: false }).run(
    CairnUi.SetPermissions.make({
      input: {
        threadId: target.threadId,
        permissions: { ...target.permissions, mode: picked.value },
      },
    }).pipe(
      Command.match({
        onSuccess: () => ComposerMessage.SucceededChange(),
        onFailure: (failure) =>
          ComposerMessage.FailedChange({
            reason: commandFailureText(failure),
          }),
      })
    )
  );
});

const handleModel = ComposerDef.update("PickedModel", ($, { spec }) => {
  const { target } = $.props;

  if (target._tag === "Hero") {
    return $.evolve({ heroModel: spec });
  }

  if (Option.isNone(spec)) {
    return $.model;
  }

  return $.evolve({ error: Option.none() }).run(
    CairnUi.SetModel.make({
      input: { threadId: target.threadId, model: spec.value },
    }).pipe(
      Command.match({
        onSuccess: () => ComposerMessage.SucceededChange(),
        onFailure: (failure) =>
          ComposerMessage.FailedChange({
            reason: commandFailureText(failure),
          }),
      })
    )
  );
});

const stopRequest = (threadId: ThreadId) =>
  CairnUi.RequestStop.make({
    input: { threadId, subagents: "keep" },
  }).pipe(
    Command.match({
      onSuccess: () => ComposerMessage.SucceededChange(),
      onFailure: (failure) =>
        ComposerMessage.FailedChange({
          reason: commandFailureText(failure),
        }),
    })
  );

const handleStop = ComposerDef.update("ClickedStop", ($) => {
  const { target } = $.props;

  if (target._tag !== "Thread") {
    return $.model;
  }

  return $.evolve({ error: Option.none() }).run(stopRequest(target.threadId));
});

interface PressedKey {
  readonly key: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly composing: boolean;
}

interface SendPress extends PressedKey {
  readonly code: string;
}

const PICK_KEYS: ReadonlySet<string> = new Set(["Enter", "Tab"]);

const MENU_KEYS: Readonly<Record<string, (index: number) => ComposerMessage>> =
  {
    ArrowDown: () => ComposerMessage.MovedHighlight({ step: 1 }),
    ArrowUp: () => ComposerMessage.MovedHighlight({ step: -1 }),
    Enter: (index) => ComposerMessage.PickedMenuItem({ index }),
    Tab: (index) => ComposerMessage.PickedMenuItem({ index }),
    Escape: () => ComposerMessage.DismissedMenu(),
  };

export const menuKey = (
  key: PressedKey,
  highlighted: number,
  takesPick: boolean
): ComposerMessage | undefined =>
  key.composing ||
  key.shift ||
  key.ctrl ||
  key.meta ||
  (PICK_KEYS.has(key.key) && !takesPick)
    ? undefined
    : MENU_KEYS[key.key]?.(highlighted);

export interface SendKeyContext {
  readonly shortcut: SendShortcut;
  readonly followUp: FollowUpBehaviour;
  readonly working: boolean;
  readonly keyboardOpen: boolean;
  readonly draft: string;
  readonly empty: boolean;
}

export const requiresMod = (shortcut: SendShortcut, draft: string): boolean =>
  shortcut === "mod-enter" ||
  (shortcut === "mod-enter-multiline" && /[\r\n]/u.test(draft));

const sendMessage = (
  context: SendKeyContext,
  alternate: boolean
): ComposerMessage => {
  if (!context.working) {
    return ComposerMessage.PressedSend();
  }

  return alternate === (context.followUp === "steer")
    ? ComposerMessage.PressedSend()
    : ComposerMessage.PressedSteer();
};

export const sendKey =
  (context: SendKeyContext) =>
  (key: SendPress): ComposerMessage | undefined => {
    if (key.key !== "Enter" || key.composing) {
      return undefined;
    }

    const mod = key.ctrl || key.meta;

    if (!mod && isSoftwareEnter(context.keyboardOpen, key.code)) {
      return undefined;
    }

    if (requiresMod(context.shortcut, context.draft)) {
      return mod && !(key.shift && context.empty)
        ? sendMessage(context, key.shift)
        : undefined;
    }

    return key.shift ? undefined : sendMessage(context, mod);
  };

export const stashKey = (
  key: PressedKey & { readonly code: string; readonly alt: boolean },
  hasDraft: boolean
): ComposerMessage | undefined => {
  if (key.composing || !isKeyPressed("stash-prompt", key)) {
    return undefined;
  }

  return hasDraft
    ? ComposerMessage.PressedStash()
    : ComposerMessage.ChangedStashMenu({ open: true, byKey: true });
};

export const recalledIndex = (
  count: number,
  index: number,
  step: number
): number => {
  if (index === -1) {
    return step < 0 ? count - 1 : -1;
  }

  return index + step >= count ? -1 : Math.max(0, index + step);
};

interface HistoryKey extends PressedKey {
  readonly alt: boolean;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
}

export const historyKey = (
  key: HistoryKey,
  draft: string,
  historyIndex: number,
  historyCount: number
): ComposerMessage | undefined => {
  if (
    historyCount === 0 ||
    key.composing ||
    key.shift ||
    key.ctrl ||
    key.meta ||
    key.alt ||
    key.selectionStart !== key.selectionEnd
  ) {
    return undefined;
  }

  if (key.key === "ArrowUp" && key.selectionStart === 0) {
    return ComposerMessage.RecalledHistory({ step: -1 });
  }

  return key.key === "ArrowDown" &&
    historyIndex !== -1 &&
    key.selectionStart === draft.length
    ? ComposerMessage.RecalledHistory({ step: 1 })
    : undefined;
};

interface EditPress extends PressedKey {
  readonly alt: boolean;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
}

const editOf = (
  key: EditPress,
  draft: string,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (key.key === "Tab") {
    return key.shift
      ? outdentLines(draft, selection)
      : indentLines(draft, selection);
  }

  return key.key === "Enter" ? newlineEdit(draft, selection) : Option.none();
};

export const editKey = (
  key: EditPress,
  draft: string,
  caret: number
): ComposerMessage | undefined => {
  if (key.composing || key.ctrl || key.meta || key.alt) {
    return undefined;
  }

  const start = key.selectionStart ?? caret;
  const selection = { start, end: key.selectionEnd ?? start };

  return Option.getOrUndefined(
    Option.map(editOf(key, draft, selection), (edit) =>
      ComposerMessage.EditedText({ edit })
    )
  );
};

export const MIN_ROWS = 2;

export const MAX_ROWS = 12;

export const rowsFor = (draft: string): number =>
  Math.min(MAX_ROWS, Math.max(MIN_ROWS, draft.split("\n").length));

export const DRAFT_SAVE_DELAY = Duration.millis(400);

const draftLoad = (scope: string) =>
  Subscription.make("draft-load", scope, (held) =>
    Stream.fromEffect(
      Effect.gen(function* () {
        const drafts = yield* DraftStore;

        return yield* drafts.restore(held);
      })
    ).pipe(
      Stream.map((draft) =>
        ComposerMessage.LoadedDraft({
          held: Option.getOrElse(draft, () => EMPTY_HELD),
        })
      )
    )
  );

const composerInbox = (scope: string) =>
  Subscription.make("composer-inbox", scope, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const inbox = yield* ComposerInbox;

        return inbox.inserts(held);
      })
    ).pipe(Stream.map((insert) => ComposerMessage.ReceivedInsert({ insert })))
  );

const draftChanges = (scope: string) =>
  Subscription.make("draft-changes", scope, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const drafts = yield* DraftStore;

        return drafts.changes(held);
      })
    ).pipe(
      Stream.map((draft) =>
        ComposerMessage.ChangedDraftElsewhere({ held: draft })
      )
    )
  );

const uploadRecovery = (brainId: BrainId) =>
  Subscription.make("upload-recovery", brainId, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* AttachmentQueue;

        return queue.cameLive(BrainId.make(held));
      })
    ).pipe(Stream.map(() => ComposerMessage.CameBackLive()))
  );

const promptStash = Subscription.make(
  "prompt-stash",
  Stream.unwrap(
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      return Stream.concat(
        Stream.fromEffect(drafts.stashes),
        drafts.stashChanges
      );
    })
  ).pipe(Stream.map((entries) => ComposerMessage.ListedStash({ entries })))
);

const dictationKey = (
  model: ComposerModel,
  key: { readonly key: string; readonly modal: boolean }
): ComposerMessage | undefined =>
  isListening(model.dictation) && key.key === "Escape" && !key.modal
    ? ComposerMessage.CancelledDictation()
    : undefined;

const pasteKey = (
  model: ComposerModel,
  key: ChordKeys & {
    readonly selectionStart: number | null;
    readonly selectionEnd: number | null;
  }
): ComposerMessage | undefined =>
  isPasteInlineChord(key)
    ? ComposerMessage.ArmedInlinePaste({
        start: key.selectionStart ?? model.caret,
        end: key.selectionEnd ?? key.selectionStart ?? model.caret,
      })
    : undefined;

const inlinePasteKeys = (model: ComposerModel) =>
  HtmlSubscription.onDocument(
    "keydown",
    (key) =>
      key.composing
        ? undefined
        : (pasteKey(model, key) ?? dictationKey(model, key)),
    { capture: true }
  );

const inlinePasteRelease = HtmlSubscription.onDocument(
  "keyup",
  ComposerMessage.DisarmedInlinePaste()
);

const keyboardChanges = Subscription.make(
  "software-keyboard",
  Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* SoftwareKeyboard;

      return changes.pipe(
        Stream.map((open) => ComposerMessage.ChangedKeyboard({ open }))
      );
    })
  )
);

const composerWidth = (scope: string) =>
  Subscription.make("composer-width", scope, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const widths = yield* ComposerWidths;

        return widths(held);
      })
    ).pipe(Stream.map((width) => ComposerMessage.MeasuredWidth({ width })))
  );

const composerLeaves = (scope: string) =>
  Subscription.make("composer-leaves", scope, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const leaves = yield* ComposerLeaves;

        return leaves(held);
      })
    ).pipe(Stream.map(() => ComposerMessage.LeftComposer()))
  );

const collapseSetting = Subscription.make(
  "composer-collapse",
  Stream.unwrap(
    Effect.gen(function* () {
      const setting = yield* ComposerCollapseSetting;

      return setting.pipe(
        Stream.map((collapsed) =>
          ComposerMessage.ChangedCollapseSetting({ collapsed })
        )
      );
    })
  )
);

const pickerKeys = threadKeys<"composer", ComposerMessage>("composer", {
  "model-picker": () => ComposerMessage.PressedPickerKey({ part: "models" }),
  thinking: () => ComposerMessage.PressedPickerKey({ part: "thinking" }),
  "permission-mode": () =>
    ComposerMessage.ChangedModeMenu({ open: true, byKey: true }),
  dictation: () => ComposerMessage.PressedDictate(),
});

const dictationSupportFound = Subscription.make(
  "dictation-support",
  dictationSupport.pipe(
    Stream.map((supported) => ComposerMessage.FoundDictation({ supported }))
  )
);

const dictationSession = (session: string) =>
  Subscription.make("dictation", session, (id) =>
    dictationEvents(id).pipe(
      Stream.map((event) => ComposerMessage.Dictated({ session: id, event }))
    )
  );

const draftSave = (scope: string, model: ComposerModel) =>
  Subscription.make(
    "draft-save",
    [scope, heldKeyOf(heldOf(model))],
    ([held, stored]) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          const drafts = yield* DraftStore;

          yield* Effect.sleep(DRAFT_SAVE_DELAY);
          yield* drafts.keep(held, heldOfKey(stored));
        })
      ).pipe(Stream.drain)
  );

const MOD_ENTER = "Ctrl+Enter or Cmd+Enter";

const MOD_SHIFT_ENTER = "Ctrl+Shift+Enter or Cmd+Shift+Enter";

export interface SendKeys {
  readonly primary: string;
  readonly alternate: string;
  readonly breaksLine: string;
}

export const sendKeysOf = (context: SendKeyContext): SendKeys =>
  requiresMod(context.shortcut, context.draft)
    ? { primary: MOD_ENTER, alternate: MOD_SHIFT_ENTER, breaksLine: "Enter" }
    : { primary: "Enter", alternate: MOD_ENTER, breaksLine: "Shift+Enter" };

const QUEUE_WORDS = "queues for when this turn ends";

const STEER_WORDS = "steers now";

export const sendHint = (context: SendKeyContext): string => {
  if (context.keyboardOpen) {
    return context.working
      ? `Return breaks the line; the ${context.followUp === "steer" ? "Steer" : "Queue"} button sends`
      : "Return breaks the line; the Send button sends";
  }

  const keys = sendKeysOf(context);

  if (!context.working) {
    return `${keys.primary} sends, ${keys.breaksLine} breaks the line`;
  }

  const [first, second] =
    context.followUp === "steer"
      ? [STEER_WORDS, QUEUE_WORDS]
      : [QUEUE_WORDS, STEER_WORDS];

  return `${keys.primary} ${first}, ${keys.alternate} ${second}, ${keys.breaksLine} breaks the line`;
};

const modelPicker = (
  h: Html.H<ComposerMessage>,
  input: {
    readonly scope: string;
    readonly choice: ModelChoice;
    readonly onHand: boolean;
    readonly openRequest: ComposerModel["pickerRequest"];
  }
) =>
  !input.onHand &&
  ModelPickerNoDeps(h, {
    key: `model:${input.scope}`,
    props: {
      selected: input.choice.chosen,
      fallbackLabel: input.choice.loaded
        ? CHOOSE_MODEL_LABEL
        : LOADING_MODELS_LABEL,
      triggerLabel: "Choose model",
      placement: "up",
      showThinking: true,
      excludeBridge: false,
      allowClear: false,
      openRequest: input.openRequest,
    },
    onEmit: {
      Selected: ({ spec }) => ComposerMessage.PickedModel({ spec }),
    },
  });

const attachButton = (
  h: Html.H<ComposerMessage>,
  scope: string,
  onHand: boolean
) =>
  !onHand &&
  h.label
    .attrs({ title: "Attach files", "data-slot": "attach" })
    .class(
      classNames(
        "relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-1 hover:text-ink-1",
        FEEDBACK_MOTION,
        FOCUS_WITHIN_RING,
        HIT_TARGET
      )
    )
    .children(
      Icon(h, "Paperclip", "regular"),
      h.input
        .attrs({
          type: "file",
          multiple: "",
          id: `composer-files-${scope}`,
          "aria-label": "Attach files",
        })
        .class("sr-only")
        .value("")
        .on("change", ({ files }) => ComposerMessage.AddedFiles({ files }))
    );

const waitingNote = (
  h: Html.H<ComposerMessage>,
  attachments: ReadonlyArray<DraftAttachment>
) => {
  const busy = attachments.filter(isBusy).length;

  return h.p
    .attrs({ role: "status", "data-slot": "send-waiting" })
    .class("px-2 text-ink-3", TYPE.small)
    .children(
      `Sends when ${busy === 1 ? "the last upload finishes" : `${String(busy)} uploads finish`}.`
    );
};

const listedCommands = <E>(
  result: AsyncResult.AsyncResult<
    { readonly commands: ReadonlyArray<SlashCommand> },
    E
  >
): ReadonlyArray<SlashCommand> =>
  AsyncResult.isSuccess(result) ? result.value.commands : NO_COMMANDS;

const typedOver = (model: ComposerModel, text: string, caret: number) => ({
  highlighted: 0,
  dismissed: Option.filter(model.dismissed, (dismissed) =>
    Option.exists(
      composerTriggerOf(text, caret),
      (trigger) =>
        trigger.start === dismissed.start &&
        text.slice(trigger.start, trigger.end) === dismissed.token
    )
  ),
  historyIndex: -1,
  requestId: model.inFlight ? model.requestId : Option.none(),
  stashNote: Option.none(),
});

const writeField = (before: string, after: string, selection: TextSelection) =>
  WriteField.make({ ref: MessageField, before, after, selection }).pipe(
    Command.map(() =>
      ComposerMessage.WroteField({ text: after, caret: selection.start })
    )
  );

const handleUpdatedDraft = ComposerDef.update(
  "UpdatedDraft",
  ($, { text, caret }) => {
    if (text === $.model.draft) {
      return $.evolve({ caret });
    }

    return Option.contains($.model.writing, text)
      ? $.evolve({ draft: text, caret, writing: Option.none() })
      : $.evolve({
          draft: text,
          caret,
          writing: Option.none(),
          ...typedOver($.model, text, caret),
        });
  }
);

const handleEditedText = ComposerDef.update("EditedText", ($, { edit }) => {
  const text = appliedEdit($.model.draft, edit);

  return $.evolve({
    writing: Option.some(text),
    ...typedOver($.model, text, edit.selection.start),
  }).run(writeField($.model.draft, text, edit.selection));
});

const handleHighlight = ComposerDef.update("MovedHighlight", ($, { step }) => {
  const count = menuRowCount(menuOf($.props, $.model, $.queries));

  if (count === 0) {
    return $.model;
  }

  return $.evolve({
    highlighted: wrappedIndex($.model.highlighted + step, count),
  }).run(
    HtmlCommand.scrollIntoView(HighlightedItem, () => Component.noop, {
      block: "nearest",
    })
  );
});

const handleDismiss = ComposerDef.update("DismissedMenu", ($) =>
  Option.match(composerTriggerOf($.model.draft, $.model.caret), {
    onNone: () => $.model,
    onSome: (trigger) =>
      $.evolve({
        dismissed: Option.some(dismissedOf($.model.draft, trigger)),
        highlighted: 0,
      }),
  })
);

const handlePick = ComposerDef.update("PickedMenuItem", ($, { index }) => {
  const menu = menuOf($.props, $.model, $.queries);
  const command = pickedAppCommand(menu, index);

  if (Option.isSome(command) && menu._tag === "Commands") {
    const cleared = withoutTrigger($.model.draft, menu.trigger);
    const written = $.evolve({
      writing: Option.some(cleared.text),
      highlighted: 0,
      dismissed: Option.none(),
      ...(command.value.name === "model"
        ? {
            expanded: true,
            pickerRequest: {
              count: $.model.pickerRequest.count + 1,
              part: "models" as const,
            },
          }
        : {}),
    })
      .emit(
        ...Option.toArray(
          Option.map(threadViewCommandOf(command.value.name), (ran) =>
            ComposerEvents.RanCommand({ command: ran })
          )
        )
      )
      .run(
        writeField($.model.draft, cleared.text, {
          start: cleared.caret,
          end: cleared.caret,
        })
      );
    const { target } = $.props;

    return command.value.name === "stop" && target._tag === "Thread"
      ? written.run(stopRequest(target.threadId))
      : written;
  }

  const applied = appliedPick($.model.draft, menu, index);

  if (Option.isNone(applied)) {
    return $.model;
  }

  return $.evolve({
    writing: Option.some(applied.value.text),
    highlighted: 0,
    dismissed: Option.none(),
    requestId: $.model.inFlight ? $.model.requestId : Option.none(),
  }).run(
    HtmlCommand.focus(MessageField, () => Component.noop),
    writeField($.model.draft, applied.value.text, {
      start: applied.value.caret,
      end: applied.value.caret,
    })
  );
});

const handleDroppedThread = ComposerDef.update(
  "DroppedThread",
  ($, { label, threadId }) => {
    const text = Option.getOrElse($.model.writing, () => $.model.draft);
    const applied = insertedAtCaret(
      text,
      Math.min($.model.caret, text.length),
      threadMentionOf(threadId, label)
    );

    return $.evolve({
      writing: Option.some(applied.text),
      dragging: false,
      expanded: true,
      ...typedOver($.model, applied.text, applied.caret),
    }).run(
      HtmlCommand.focus(MessageField, () => Component.noop),
      writeField(text, applied.text, {
        start: applied.caret,
        end: applied.caret,
      })
    );
  }
);

const handleRecall = ComposerDef.update("RecalledHistory", ($, { step }) => {
  const { history } = $.props;
  const index = recalledIndex(history.length, $.model.historyIndex, step);

  if (history.length === 0 || index === $.model.historyIndex) {
    return $.model;
  }

  const stash = $.model.historyIndex === -1 ? $.model.draft : $.model.stash;
  const text = index === -1 ? stash : (history[index] ?? "");

  return $.evolve({
    writing: Option.some(text),
    historyIndex: index,
    stash,
    dismissed: Option.map(composerTriggerOf(text, text.length), (trigger) =>
      dismissedOf(text, trigger)
    ),
  }).run(
    writeField($.model.draft, text, {
      start: text.length,
      end: text.length,
    })
  );
});

const finishDictation = (session: string) =>
  FinishDictation.make({ session }).pipe(Command.map(() => Component.noop));

const handlePressedDictate = ComposerDef.update("PressedDictate", ($) => {
  const { dictation } = $.model;

  if (!dictation.supported) {
    return $.evolve({
      dictation: { ...dictation, note: Option.some("unsupported" as const) },
    });
  }

  return Option.match(dictation.session, {
    onNone: () =>
      $.evolve({
        dictation: startedDictation(dictation, composerScope($.props.target)),
      }),
    onSome: (session) =>
      session.finishing
        ? $.model
        : $.evolve({
            dictation: withSession(dictation, () => ({ finishing: true })),
          }).run(finishDictation(session.id)),
  });
});

const handleDictated = ComposerDef.update(
  "Dictated",
  ($, { session, event }) => {
    const { dictation } = $.model;

    if (!isSessionOf(dictation, session)) {
      return $.model;
    }

    return Match.valueTags(event, {
      Started: ({ disclose }) =>
        $.evolve({ dictation: withSession(dictation, () => ({ disclose })) }),
      Failed: ({ problem }) =>
        $.evolve({ dictation: { ...dictation, note: Option.some(problem) } }),
      Heard: ({ final, interim }) => {
        const heard = withSession(dictation, () => ({ interim }));

        if (final.trim() === "") {
          return $.evolve({ dictation: heard });
        }

        const before = Option.getOrElse($.model.writing, () => $.model.draft);
        const placed = dictatedInto(before, $.model.caret, final);

        return $.evolve({
          dictation: heard,
          writing: Option.some(placed.text),
          ...typedOver($.model, placed.text, placed.caret),
          caret: placed.caret,
        }).run(
          writeField(before, placed.text, {
            start: placed.caret,
            end: placed.caret,
          })
        );
      },
      Ended: () => {
        const ended = { ...dictation, session: Option.none() };
        const sendAfter = Option.flatMap(
          dictation.session,
          (current) => current.sendAfter
        );

        if (Option.isNone(sendAfter)) {
          return $.evolve({ dictation: ended });
        }

        const plan = sendPlan(
          $.props,
          {
            ...$.model,
            dictation: ended,
            draft: Option.getOrElse($.model.writing, () => $.model.draft),
            writing: Option.none(),
          },
          sendAfter.value,
          choiceNow($)
        );

        return $.set(plan.model)
          .emit(...plan.events)
          .run(...plan.commands);
      },
    });
  }
);

interface SendActionsInput {
  readonly working: boolean;
  readonly held: boolean;
  readonly hasDraft: boolean;
  readonly blocked: boolean;
  readonly waiting: boolean;
  readonly sending: boolean;
  readonly steer: boolean;
  readonly stopping: boolean;
  readonly stopRequested: boolean;
  readonly keys: SendKeys;
  readonly followUp: FollowUpBehaviour;
}

const followUpButton = (
  h: Html.H<ComposerMessage>,
  input: SendActionsInput,
  steers: boolean
) => {
  const primary = steers === (input.followUp === "steer");
  const key = primary ? input.keys.primary : input.keys.alternate;
  const busy = input.sending || input.waiting;

  return Button(
    h,
    {
      ...buttonDefaults<ComposerMessage>(),
      size: "small",
      variant: primary ? "primary" : "secondary",
      isBusy: busy && input.steer === steers,
      isDisabled: busy || (!steers && input.blocked),
      onPress: Option.some(
        steers ? ComposerMessage.PressedSteer() : ComposerMessage.PressedSend()
      ),
      label: Option.some(
        steers
          ? `Steer: send now, between the model's steps (${key})`
          : `Queue: send when this turn ends (${key})`
      ),
    },
    steers ? [Icon(h, "CornerDownLeft", "small"), "Steer"] : ["Queue"]
  );
};

const sendActions = (h: Html.H<ComposerMessage>, input: SendActionsInput) => {
  const { hasDraft, sending, steer, waiting, working } = input;
  const steersByDefault = input.followUp === "steer";

  return h.div.class("flex shrink-0 items-center gap-1.5").children(
    working &&
      !input.held &&
      hasDraft && [
        followUpButton(h, input, !steersByDefault),
        followUpButton(h, input, steersByDefault),
      ],
    !working &&
      Button(
        h,
        {
          ...buttonDefaults<ComposerMessage>(),
          size: "small",
          variant: "primary",
          isBusy: (sending || waiting) && !steer,
          isDisabled:
            !hasDraft || input.held || input.blocked || sending || waiting,
          onPress: Option.some(ComposerMessage.PressedSend()),
        },
        ["Send"]
      ),
    working &&
      Button(
        h,
        {
          ...buttonDefaults<ComposerMessage>(),
          size: "small",
          variant: hasDraft && !input.held ? "secondary" : "danger",
          isBusy: input.stopping,
          isDisabled: input.stopRequested,
          onPress: Option.some(ComposerMessage.ClickedStop()),
        },
        [Icon(h, "Square", "small"), "Stop"]
      )
  );
};

interface ModeMenuInput {
  readonly scope: string;
  readonly mode: PermissionMode;
  readonly modes: ReadonlyArray<PermissionMode>;
  readonly open: boolean;
  readonly byKey: boolean;
}

export const modeChoicesOf = (
  mode: PermissionMode,
  pickable: ReadonlyArray<PermissionMode>
): ReadonlyArray<{
  readonly mode: PermissionMode;
  readonly pickable: boolean;
}> =>
  pickable.includes(mode)
    ? pickable.map((each) => ({ mode: each, pickable: true }))
    : [
        { mode, pickable: false },
        ...pickable.map((each) => ({ mode: each, pickable: true })),
      ];

const MODE_ICON: Readonly<Record<PermissionMode, IconName>> = {
  "read-only": "Eye",
  "approval-required": "Lock",
  "auto-accept-edits": "PenLine",
  auto: "ShieldCheck",
  "full-access": "LockOpen",
};

const modeMenu = (h: Html.H<ComposerMessage>, input: ModeMenuInput) => {
  const choices = modeChoicesOf(input.mode, input.modes);

  return KitMenu(h, {
    key: `mode:${input.scope}`,
    props: {
      open: input.open,
      items: choices.map((choice) => ({
        value: choice.mode,
        label: modeWord(choice.mode),
        disabled: !choice.pickable,
      })),
      side: "top",
      align: "start",
      ...(input.byKey ? { openMethod: "keyboard" as const } : {}),
    },
    onEmit: {
      RequestedOpen: () =>
        ComposerMessage.ChangedModeMenu({ open: true, byKey: false }),
      RequestedClose: () =>
        ComposerMessage.ChangedModeMenu({ open: false, byKey: false }),
      Picked: ({ value }) => ComposerMessage.PickedMode({ value }),
      Highlighted: Function.constUndefined,
      RequestedQuery: Function.constUndefined,
      Settled: Function.constUndefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        menu
          .trigger({
            element: h.button.attrs({
              type: "button",
              "data-slot": "permission-mode",
              "aria-label": `Permission mode: ${modeWord(input.mode)}`,
              title: modeDescription(input.mode),
            }),
          })
          .class(
            classNames(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-2 hover:bg-select-1 hover:text-ink-1 data-popup-open:bg-select-2 data-popup-open:text-ink-1",
              TYPE.small,
              WEIGHT_MEDIUM,
              FOCUS_RING,
              FEEDBACK_MOTION,
              HIT_HEIGHT
            )
          )
          .children(
            Icon(h, MODE_ICON[input.mode], "small"),
            h.span.children(modeWord(input.mode)),
            Icon(h, "ChevronDown", "small")
          ),
        menu
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            menu
              .popup(h.div)
              .attrs({
                "data-slot": "permission-menu",
                "aria-label": "Permission mode",
              })
              .class(MENU_POPUP_CLASS, "w-[min(20rem,calc(100vw-2rem))]")
              .children(
                choices.map((choice) =>
                  menu
                    .item({ element: h.div, value: choice.mode })
                    .attr(
                      "aria-current",
                      choice.mode === input.mode ? "true" : undefined
                    )
                    .class(menuItemClass(false), "items-start")
                    .children(modeItemContent(h, choice.mode, input.mode))
                )
              )
          )
      ),
  });
};

const restsWhenIdle = (model: ComposerModel, target: ComposerTarget) =>
  model.collapseSetting && target._tag === "Thread";

const collapsedOf = (
  model: ComposerModel,
  target: ComposerTarget,
  menuOpen: boolean
): boolean =>
  isCollapsed({
    setting: restsWhenIdle(model, target),
    expanded: model.expanded,
    holding:
      model.focused ||
      menuOpen ||
      model.modeMenuOpen ||
      model.stashMenuOpen ||
      model.dragging,
  });

const draftStatus = (
  h: Html.H<ComposerMessage>,
  model: ComposerModel,
  look: ComposerLook,
  placeholder: string
) => [
  Option.isSome(model.pendingSend) &&
    !look.collapsed &&
    waitingNote(h, model.attachments),
  look.collapsed &&
    collapsedPreview(h, {
      draft: model.draft,
      placeholder,
      attachments: model.attachments.length,
    }),
];

interface ModeControlInput extends ModeMenuInput {
  readonly layout: FooterLayout;
  readonly choice: ModelChoice;
  readonly workspaceLabel: string;
  readonly canStash: boolean;
}

const modeControl = (h: Html.H<ComposerMessage>, input: ModeControlInput) =>
  isFolded(input.layout, "mode")
    ? moreMenu(h, {
        scope: input.scope,
        layout: input.layout,
        model: input.choice.chosen,
        modelFallback: input.choice.loaded
          ? CHOOSE_MODEL_LABEL
          : LOADING_MODELS_LABEL,
        mode: input.mode,
        modeChoices: modeChoicesOf(input.mode, input.modes),
        workspaceLabel: input.workspaceLabel,
        open: input.open,
        byKey: input.byKey,
        onOpenChange: (open) =>
          ComposerMessage.ChangedModeMenu({ open, byKey: false }),
        canStash: input.canStash,
        onPickModel: ComposerMessage.PickedMoreModel(),
        onPickMode: (value) => ComposerMessage.PickedMode({ value }),
        onStash: ComposerMessage.PickedMoreStash(),
      })
    : modeMenu(h, input);

export const ComposerNoDeps = ComposerDef.make({
  init: () => ({
    draft: "",
    caret: 0,
    writing: Option.none(),
    highlighted: 0,
    dismissed: Option.none(),
    heroMode: DEFAULT_PERMISSION_MODE,
    heroModel: Option.none(),
    error: Option.none(),
    inFlight: false,
    requestId: Option.none(),
    launched: Option.none(),
    steer: false,
    historyIndex: -1,
    stash: "",
    restored: false,
    attachments: [],
    nextAttachment: 0,
    pendingSend: Option.none(),
    dragging: false,
    keyboardOpen: false,
    pickerRequest: NO_OPEN_REQUEST,
    modeMenuOpen: false,
    modeMenuByKey: false,
    focused: false,
    loaded: EMPTY_HELD,
    inlinePaste: Option.none(),
    stashed: [],
    stashMenuOpen: false,
    stashMenuByKey: false,
    stashNote: Option.none(),
    width: Option.none(),
    collapseSetting: false,
    expanded: false,
    dictation: IDLE_DICTATION,
  }),
  update: {
    UpdatedDraft: handleUpdatedDraft,
    EditedText: handleEditedText,
    WroteField: ($, { text, caret }) =>
      Option.contains($.model.writing, text) || $.model.draft === text
        ? $.evolve({ draft: text, caret, writing: Option.none() })
        : $.model,
    PressedSend: sendAs(false),
    PressedSteer: sendAs(true),
    RecalledHistory: handleRecall,
    LoadedDraft: handleLoadedDraft,
    ChangedDraftElsewhere: handleChangedElsewhere,
    ChangedFocus: ($, { focused }) =>
      $.evolve({ focused, expanded: focused || $.model.expanded }),
    CameBackLive: handleCameBackLive,
    PastedText: handlePastedText,
    ArmedInlinePaste: ($, { start, end }) =>
      $.evolve({ inlinePaste: Option.some({ start, end }) }),
    DisarmedInlinePaste: ($) =>
      Option.isSome($.model.inlinePaste)
        ? $.evolve({ inlinePaste: Option.none() })
        : $.model,
    PressedStash: stashHandler("PressedStash"),
    PickedMoreStash: stashHandler("PickedMoreStash"),
    StashedDraft: handleStashed,
    FailedStash: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ListedStash: ($, { entries }) => $.evolve({ stashed: entries }),
    ChangedStashMenu: handleStashMenu,
    PickedStash: handlePickedStash,
    UnstashedDraft: handleUnstashed,
    ReceivedInsert: handleReceivedInsert,
    AddedFiles: handleAddedFiles,
    EnteredDrag: ($) =>
      $.model.dragging ? $.model : $.evolve({ dragging: true }),
    LeftDrag: ($) =>
      $.model.dragging ? $.evolve({ dragging: false }) : $.model,
    StagedAttachment: handleStaged,
    RefusedAttachment: handleRefusedAttachment,
    SteppedUpload: handleStepped,
    ClickedRetryAttachment: handleRetryAttachment,
    ClickedRemoveAttachment: handleRemoveAttachment,
    ShowedAttachmentImage: ($) => $.model,
    CheckedDraftAttachments: handleChecked,
    RefusedSendAttachments: handleRefusedSend,
    FoundProjectThread: handleFoundProjectThread,
    CarriedDraft: handleCarriedDraft,
    MovedHighlight: handleHighlight,
    PickedMenuItem: handlePick,
    DroppedThread: handleDroppedThread,
    DismissedMenu: handleDismiss,
    MintedRequest: proceed,
    PickedMode: handleMode,
    PickedModel: handleModel,
    ClickedStop: handleStop,
    MintedThread: handleMinted,
    LaunchedThread: handleLaunched,
    SentTurn: handleSent,
    StampedModel: handleStamped,
    FailedSend: handleFailedSend,
    SucceededChange: ($) => $.model,
    FailedChange: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ChangedKeyboard: ($, { open }) => $.evolve({ keyboardOpen: open }),
    PressedPickerKey: ($, { part }) =>
      $.props.place === undefined
        ? $.evolve({
            expanded: true,
            pickerRequest: { count: $.model.pickerRequest.count + 1, part },
          })
        : $.model,
    ChangedModeMenu: ($, { open, byKey }) =>
      $.evolve({ modeMenuOpen: open, modeMenuByKey: open && byKey }),
    MeasuredWidth: ($, { width }) => $.evolve({ width: Option.some(width) }),
    ChangedCollapseSetting: ($, { collapsed }) =>
      $.evolve({ collapseSetting: collapsed }),
    LeftComposer: ($) =>
      $.model.expanded ? $.evolve({ expanded: false }) : $.model,
    PickedMoreModel: ($) =>
      $.evolve({
        modeMenuOpen: false,
        expanded: true,
        pickerRequest: {
          count: $.model.pickerRequest.count + 1,
          part: "models",
        },
      }),
    FoundDictation: ($, { supported }) =>
      $.evolve({ dictation: { ...$.model.dictation, supported } }),
    PressedDictate: handlePressedDictate,
    CancelledDictation: ($) =>
      $.evolve({
        dictation: { ...$.model.dictation, session: Option.none() },
      }),
    DismissedDictationNote: ($) =>
      $.evolve({ dictation: { ...$.model.dictation, note: Option.none() } }),
    Dictated: handleDictated,
  },
  subscriptions: ($) => {
    const scope = composerScope($.props.target);

    return [
      draftLoad(scope),
      $.model.restored && draftSave(scope, $.model),
      draftChanges(scope),
      $.model.restored && !$.model.inFlight && composerInbox(scope),
      $.model.attachments.some(isRecoverable) &&
        uploadRecovery($.props.brainId),
      promptStash,
      inlinePasteKeys($.model),
      Option.isSome($.model.inlinePaste) && inlinePasteRelease,
      keyboardChanges,
      pickerKeys,
      dictationSupportFound,
      ...Option.toArray(
        Option.map($.model.dictation.session, (session) =>
          dictationSession(session.id)
        )
      ),
      composerWidth(scope),
      collapseSetting,
      restsWhenIdle($.model, $.props.target) &&
        $.model.expanded &&
        composerLeaves(scope),
    ];
  },
  view: (h, model) => {
    const { target } = h.props;
    const sending = model.inFlight;
    const scope = composerScope(target);
    const hintId = `composer-hint-${scope}`;
    const stopping = h.isRunning(CairnUi.RequestStop);
    const mode =
      target._tag === "Thread" ? target.permissions.mode : model.heroMode;
    const modes = target._tag === "Thread" ? target.modes : PICKABLE_MODES;
    const working = target._tag === "Thread" && target.working;
    const choice = modelChoiceOf(
      h.props,
      model.heroModel,
      brainSettingsOf(h.queries.settings)
    );
    const needsModel = !choice.ready;
    const menuId = `composer-menu-${scope}`;
    const menu = menuOf(h.props, model, h.queries);
    const menuOpen = menu._tag !== "Closed";
    const menuRows = menuRowCount(menu);
    const highlighted = wrappedIndex(model.highlighted, menuRows);
    const sendContext: SendKeyContext = {
      shortcut: h.props.sendShortcut,
      followUp: h.props.followUp,
      working,
      keyboardOpen: model.keyboardOpen,
      draft: model.draft,
      empty: !hasContent(model),
    };
    const place = placeOfProps(h.props);
    const held = heldNoteOf(h.props);
    const onSendKey = sendKey(sendContext);
    const hasDraft = hasWords(model);
    const waiting = Option.isSome(model.pendingSend);
    const lengthNotice = lengthNoticeOf(model.draft.trim().length);
    const layout = footerLayoutFor(model, {
      working,
      held: Option.isSome(held),
      onHand: Option.isSome(place),
    });
    const collapsed = collapsedOf(model, target, menuOpen);
    const look = composerLookOf(collapsed);

    return h.form
      .attrs({
        "data-slot": "composer",
        "aria-label": "Composer",
        "data-composer-scope": scope,
        "data-collapsed": look.state,
      })
      .class(
        classNames(
          "relative flex gap-1 rounded-(--radius-large) bg-surface-raised p-2 shadow-(--elevation-2)",
          look.form,
          FOCUS_WITHIN_RING,
          model.dragging &&
            "outline-2 outline-offset-1 outline-dashed outline-stroke-focus"
        )
      )
      .attr("data-dragging", model.dragging ? "true" : "false")
      .on("submit", ComposerMessage.PressedSend())
      .dropTarget({ accepts: ["Files", THREAD_DRAG_TYPE], dropEffect: "copy" })
      .on("drop", ({ data, files }) =>
        files.length > 0
          ? ComposerMessage.AddedFiles({ files })
          : Option.match(draggedThreadOf(data), {
              onNone: () => ComposerMessage.LeftDrag(),
              onSome: (dragged) => ComposerMessage.DroppedThread(dragged),
            })
      )
      .on("dragenter", ComposerMessage.EnteredDrag())
      .on("dragleave", ComposerMessage.LeftDrag())
      .children(
        model.dragging &&
          h.div
            .attrs({ "data-slot": "drop-hint", "aria-hidden": "true" })
            .class(
              "pointer-events-none absolute inset-0 z-(--layer-raised) flex items-center justify-center gap-2 rounded-(--radius-large) bg-surface-raised/90 text-ink-1",
              TYPE.ui,
              WEIGHT_MEDIUM
            )
            .children(
              Icon(h, "Paperclip", "regular"),
              "Drop to add to the message"
            ),
        menuOpen &&
          ComposerMenuView(h, {
            id: menuId,
            menu,
            highlighted,
            highlightedRef: HighlightedItem,
            onPick: (index) => ComposerMessage.PickedMenuItem({ index }),
          }),
        h.div.class(look.tray).children(
          attachmentTray(h, model.attachments, {
            brainId: h.props.brainId,
            onRemove: (localId) =>
              ComposerMessage.ClickedRemoveAttachment({ localId }),
            onRetry: (localId) =>
              ComposerMessage.ClickedRetryAttachment({ localId }),
            onImageLoad: ComposerMessage.ShowedAttachmentImage(),
          })
        ),
        draftStatus(h, model, look, h.props.placeholder),
        h.textarea
          .ref(MessageField)
          .attrs({
            "aria-label": "Message",
            "aria-describedby": hintId,
            "aria-autocomplete": "list",
            "aria-expanded": menuRows > 0 ? "true" : "false",
            ...(menuRows > 0
              ? {
                  "aria-controls": menuId,
                  "aria-activedescendant": menuOptionId(menuId, highlighted),
                }
              : {}),
            placeholder: h.props.placeholder,
            rows: String(rowsFor(model.draft)),
          })
          .class(look.message, TYPE.body, TOUCH_INPUT_TEXT)
          .value(model.draft)
          .on("input", ({ value, selectionStart }) =>
            ComposerMessage.UpdatedDraft({
              text: value,
              caret: selectionStart ?? value.length,
            })
          )
          .on("focus", ComposerMessage.ChangedFocus({ focused: true }))
          .on("blur", ComposerMessage.ChangedFocus({ focused: false }))
          .on(
            "keydown",
            (key) =>
              (menuOpen
                ? menuKey(key, highlighted, menuTakesPick(menu))
                : historyKey(
                    key,
                    model.draft,
                    model.historyIndex,
                    h.props.history.length
                  )) ??
              stashKey(key, hasDraft) ??
              onSendKey(key) ??
              editKey(key, model.draft, model.caret),
            { preventDefault: true }
          )
          .on(
            "paste",
            ({ files, text }) => {
              if (files.length > 0) {
                return ComposerMessage.AddedFiles({ files });
              }

              return h.props.place === undefined &&
                pastesAsFile({
                  text,
                  draftLength: model.draft.length,
                  attachmentCount: model.attachments.length,
                  inFlight: model.inFlight,
                })
                ? ComposerMessage.PastedText({
                    text,
                    file: pastedFile(
                      text,
                      model.attachments.map(({ name }) => name)
                    ),
                  })
                : undefined;
            },
            { preventDefault: true }
          ),
        dictationPill(h, model.dictation, {
          onFinish: ComposerMessage.PressedDictate(),
          onCancel: ComposerMessage.CancelledDictation(),
          keyText: dictationKeyText(),
        }),
        h.div
          .attrs({
            "data-slot": "composer-footer",
            "data-folded": layout.folded.join(" "),
          })
          .class(look.footer)
          .children(
            h.div.class(footerControlsClass(look, layout)).children(
              attachButton(h, scope, Option.isSome(place)),
              dictateButton(
                h,
                model.dictation,
                ComposerMessage.PressedDictate(),
                dictationKeyText()
              ),
              modelPicker(h, {
                scope,
                choice,
                onHand: Option.isSome(place),
                openRequest: model.pickerRequest,
              }),
              modeControl(h, {
                scope,
                mode,
                modes,
                open: model.modeMenuOpen,
                byKey: model.modeMenuByKey,
                layout,
                choice,
                workspaceLabel: h.props.workspaceLabel,
                canStash: canStash(model),
              }),
              stashMenu(h, {
                scope,
                brainId: h.props.brainId,
                entries: model.stashed,
                open: model.stashMenuOpen,
                byKey: model.stashMenuByKey,
                keyText: stashKeyText(),
                onOpenChange: (open) =>
                  ComposerMessage.ChangedStashMenu({ open, byKey: false }),
                onPick: (id) => ComposerMessage.PickedStash({ id }),
              }),
              placePill(h, layout, place, h.props.workspaceLabel)
            ),
            h.span
              .attr("id", hintId)
              .class("sr-only")
              .children(Option.getOrElse(held, () => sendHint(sendContext))),
            sendActions(h, {
              working,
              held: Option.isSome(held),
              hasDraft,
              blocked: needsModel,
              waiting,
              sending,
              steer: model.steer,
              stopping,
              stopRequested: target._tag === "Thread" && target.stopRequested,
              keys: sendKeysOf(sendContext),
              followUp: h.props.followUp,
            })
          ),
        heldNote(h, held, look.collapsed),
        Option.isSome(lengthNotice) &&
          h.p
            .attrs({ role: "status", "data-slot": "length-left" })
            .class(
              "w-full px-2 pt-1",
              lengthNotice.value.over ? "text-tone-failed" : "text-ink-3",
              TYPE.small
            )
            .children(lengthNotice.value.text),
        ...dictationNotes(
          h,
          model.dictation,
          ComposerMessage.DismissedDictationNote()
        ),
        Option.isSome(model.stashNote) &&
          h.p
            .attrs({ role: "status", "data-slot": "stash-note" })
            .class("w-full px-2 pt-1 text-ink-2", TYPE.small)
            .children(model.stashNote.value),
        needsModel &&
          choice.loaded &&
          Option.isNone(model.error) &&
          h.p
            .attrs({ role: "status", "data-slot": "model-needed" })
            .class("w-full px-2 pt-1 text-ink-2", TYPE.small)
            .children(choice.neededText),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("w-full px-2 pt-1 text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
