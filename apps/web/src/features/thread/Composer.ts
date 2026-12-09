import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  DEFAULT_PERMISSION_MODE,
  DEFAULT_WARN_PERCENT,
  ModelSpec,
  PermissionMode,
  Permissions,
} from "@cairn/domain/Types";
import { Duration, Effect, Match, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { DraftStore } from "../../domain/DraftStore.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_WITHIN_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SlashCommandsQuery, SubmitTurn } from "../../queries/BrainCommands.ts";
import type { CommandScope, SlashCommand } from "../../queries/BrainWire.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { ClearDraft, MintId } from "../../queries/ClientCommands.ts";
import {
  callFailureText,
  commandFailureText,
  modeWord,
  PERMISSION_MODES,
} from "../Describe.ts";
import { ModelPickerNoDeps } from "../models/ModelPicker.ts";
import {
  matchingCommands,
  mayTrigger,
  SlashMenu,
  slashOptionId,
  slashTriggerOf,
  withCommand,
  wrappedIndex,
} from "./SlashMenu.ts";

export const ComposerTarget = UiSchema.TaggedEnum({
  Thread: {
    threadId: ThreadId,
    permissions: Permissions,
    modeCeiling: PermissionMode,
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
  PickedCommand: { index: Schema.Finite },
  DismissedMenu: {},
  PickedMode: { value: Schema.String },
  PickedModel: { spec: Schema.Option(ModelSpec) },
  ClickedStop: {},
  MintedRequest: { requestId: Schema.String },
  MintedThread: { threadId: Schema.String },
  LaunchedThread: { threadId: ThreadId },
  SentTurn: { threadId: ThreadId },
  FailedSend: { reason: Schema.String },
  SucceededChange: {},
  FailedChange: { reason: Schema.String },
  PressedSteer: {},
  RecalledHistory: { step: Schema.Finite },
  LoadedDraft: { text: Schema.String },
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
    steer: Schema.Boolean,
    state: OutboxState,
  },
});

export const ComposerProps = Schema.Struct({
  brainId: BrainId,
  target: ComposerTarget,
  sendShortcut: SendShortcut,
  modelLabel: Schema.String,
  workspaceLabel: Schema.String,
  placeholder: Schema.String,
  history: Schema.Array(Schema.String),
});

export type ComposerProps = typeof ComposerProps.Type;

export const ComposerModel = Schema.Struct({
  draft: Schema.String,
  caret: Schema.Finite,
  highlighted: Schema.Finite,
  menuDismissed: Schema.Boolean,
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
});

export type ComposerModel = typeof ComposerModel.Type;

export const commandScopeOf = (target: ComposerTarget): CommandScope =>
  Match.valueTags(target, {
    Thread: ({ threadId }): CommandScope => ({ _tag: "Thread", threadId }),
    Hero: ({ projectId }): CommandScope => ({ _tag: "Project", projectId }),
  });

const ComposerDef = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
  queries: {
    commands: {
      query: SlashCommandsQuery,
      args: ({ props, model }) =>
        mayTrigger(model.draft)
          ? { brainId: props.brainId, scope: commandScopeOf(props.target) }
          : undefined,
    },
  },
});

const MessageField = Html.ref("Composer.message", "textarea");

const HighlightedCommand = Html.ref("Composer.highlightedCommand", "button");

const NO_COMMANDS: ReadonlyArray<SlashCommand> = [];

export const menuCommandsOf = (
  model: ComposerModel,
  commands: ReadonlyArray<SlashCommand>
): ReadonlyArray<SlashCommand> =>
  model.menuDismissed
    ? NO_COMMANDS
    : Option.match(slashTriggerOf(model.draft, model.caret), {
        onNone: () => NO_COMMANDS,
        onSome: (trigger) => matchingCommands(commands, trigger),
      });

const submitted = (
  brainId: BrainId,
  threadId: ThreadId,
  text: string,
  requestId: string,
  steer: boolean
) =>
  SubmitTurn.make({
    brainId,
    threadId,
    text,
    requestId: RequestId.make(requestId),
    ...(steer ? { mode: "steer" as const } : {}),
  }).pipe(
    Command.match({
      onSuccess: () => ComposerMessage.SentTurn({ threadId }),
      onFailure: (failure) =>
        ComposerMessage.FailedSend({ reason: callFailureText(failure) }),
    })
  );

export const composerScope = (target: ComposerTarget): string =>
  Match.valueTags(target, {
    Thread: ({ threadId }) => threadId,
    Hero: ({ projectId }) => `hero-${projectId}`,
  });

const mintThread = () =>
  MintId.make({ prefix: "thread" }).pipe(
    Command.map((threadId) => ComposerMessage.MintedThread({ threadId }))
  );

const nextStep = (
  props: ComposerProps,
  model: ComposerModel,
  requestId: string
) => {
  const text = model.draft.trim();

  return Match.valueTags(props.target, {
    Thread: ({ threadId }) =>
      submitted(props.brainId, threadId, text, requestId, model.steer),
    Hero: () =>
      Option.match(model.launched, {
        onSome: (threadId) =>
          submitted(props.brainId, threadId, text, requestId, false),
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
  props.target._tag === "Thread"
    ? [
        ComposerEvents.Outbox({
          requestId,
          text: model.draft.trim(),
          steer: model.steer,
          state,
        }),
      ]
    : [];

const proceed = ComposerDef.update("MintedRequest", ($, { requestId }) =>
  $.evolve({ requestId: Option.some(requestId) })
    .emit(...outboxOf($.props, $.model, requestId, "sending"))
    .run(nextStep($.props, $.model, requestId))
);

const sendAs = (steer: boolean) =>
  ComposerDef.update(($) => {
    const text = $.model.draft.trim();

    if (text === "" || $.model.inFlight) {
      return $.model;
    }

    const evolved: ComposerModel = {
      ...$.model,
      error: Option.none(),
      inFlight: true,
      steer,
    };
    const next = $.evolve({ error: Option.none(), inFlight: true, steer });

    return Option.match($.model.requestId, {
      onSome: (requestId) =>
        next
          .emit(...outboxOf($.props, evolved, requestId, "sending"))
          .run(nextStep($.props, evolved, requestId)),
      onNone: () =>
        next.run(
          MintId.make({ prefix: "msg" }).pipe(
            Command.map((requestId) =>
              ComposerMessage.MintedRequest({ requestId })
            )
          )
        ),
    });
  });

const handleMinted = ComposerDef.update("MintedThread", ($, { threadId }) => {
  const { target } = $.props;

  if (target._tag !== "Hero") {
    return $.model;
  }

  const minted = ThreadId.make(threadId);

  return $.emit(ComposerEvents.Launching({ threadId: minted })).run(
    CairnUi.LaunchProjectThread.make({
      input: {
        projectId: target.projectId,
        threadId: minted,
        launch: {
          title: Option.none(),
          model: $.model.heroModel,
          workspace: { _tag: "ProjectCheckout", branch: Option.none() },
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
          ComposerMessage.FailedSend({ reason: commandFailureText(failure) }),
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
    .run(ClearDraft.make({ scope: composerScope($.props.target) }))
);

const handleFailedSend = ComposerDef.update("FailedSend", ($, { reason }) => {
  const next = $.evolve({ error: Option.some(reason), inFlight: false });

  return Option.match($.model.requestId, {
    onNone: () => next,
    onSome: (requestId) =>
      next.emit(...outboxOf($.props, $.model, requestId, "failed")),
  });
});

const decodeMode = Schema.decodeUnknownOption(PermissionMode);

const handleMode = ComposerDef.update("PickedMode", ($, { value }) => {
  const picked = decodeMode(value);

  if (Option.isNone(picked)) {
    return $.model;
  }

  const { target } = $.props;

  if (target._tag === "Hero") {
    return $.evolve({ heroMode: picked.value });
  }

  return $.evolve({ error: Option.none() }).run(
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

const handleStop = ComposerDef.update("ClickedStop", ($) => {
  const { target } = $.props;

  if (target._tag !== "Thread") {
    return $.model;
  }

  return $.evolve({ error: Option.none() }).run(
    CairnUi.RequestStop.make({
      input: { threadId: target.threadId, subagents: "keep" },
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

interface PressedKey {
  readonly key: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly composing: boolean;
}

const MENU_KEYS: Readonly<Record<string, (index: number) => ComposerMessage>> =
  {
    ArrowDown: () => ComposerMessage.MovedHighlight({ step: 1 }),
    ArrowUp: () => ComposerMessage.MovedHighlight({ step: -1 }),
    Enter: (index) => ComposerMessage.PickedCommand({ index }),
    Tab: (index) => ComposerMessage.PickedCommand({ index }),
    Escape: () => ComposerMessage.DismissedMenu(),
  };

export const menuKey = (
  key: PressedKey,
  highlighted: number
): ComposerMessage | undefined =>
  key.composing || key.shift || key.ctrl || key.meta
    ? undefined
    : MENU_KEYS[key.key]?.(highlighted);

export const sendKey =
  (shortcut: SendShortcut, working: boolean) =>
  (key: PressedKey): ComposerMessage | undefined => {
    if (key.key !== "Enter" || key.composing) {
      return undefined;
    }

    const mod = key.ctrl || key.meta;

    if (shortcut === "enter") {
      if (key.shift) {
        return undefined;
      }

      return working && mod
        ? ComposerMessage.PressedSteer()
        : ComposerMessage.PressedSend();
    }

    if (!mod) {
      return undefined;
    }

    return working && key.shift
      ? ComposerMessage.PressedSteer()
      : ComposerMessage.PressedSend();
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

        return yield* drafts.load(held);
      })
    ).pipe(
      Stream.map((text) =>
        ComposerMessage.LoadedDraft({ text: Option.getOrElse(text, () => "") })
      )
    )
  );

const draftSave = (scope: string, draft: string) =>
  Subscription.make("draft-save", [scope, draft], ([held, text]) =>
    Stream.fromEffect(
      Effect.gen(function* () {
        const drafts = yield* DraftStore;

        yield* Effect.sleep(DRAFT_SAVE_DELAY);
        yield* drafts.save(held, text);
      })
    ).pipe(Stream.drain)
  );

const modesUnder = (ceiling: PermissionMode): ReadonlyArray<PermissionMode> =>
  PERMISSION_MODES.slice(0, PERMISSION_MODES.indexOf(ceiling) + 1);

const SHORTCUT_HINT: Readonly<Record<SendShortcut, string>> = {
  enter: "Enter sends, Shift+Enter breaks the line",
  "mod-enter": "Ctrl+Enter or Cmd+Enter sends",
};

const WORKING_HINT: Readonly<Record<SendShortcut, string>> = {
  enter:
    "Enter queues for when this turn ends, Ctrl+Enter or Cmd+Enter steers now, Shift+Enter breaks the line",
  "mod-enter":
    "Ctrl+Enter or Cmd+Enter queues for when this turn ends, adding Shift steers now",
};

const QUEUE_KEY: Readonly<Record<SendShortcut, string>> = {
  enter: "Enter",
  "mod-enter": "Ctrl+Enter or Cmd+Enter",
};

const STEER_KEY: Readonly<Record<SendShortcut, string>> = {
  enter: "Ctrl+Enter or Cmd+Enter",
  "mod-enter": "Ctrl+Shift+Enter or Cmd+Shift+Enter",
};

const isModelSpec = Schema.is(ModelSpec);

const selectedModelOf = (
  target: ComposerTarget,
  heroModel: Option.Option<ModelSpec>,
  modelLabel: string
): Option.Option<string> => {
  if (target._tag === "Hero") {
    return heroModel;
  }

  if (isModelSpec(modelLabel)) {
    return Option.some(modelLabel);
  }

  return Option.none();
};

const listedCommands = <E>(
  result: AsyncResult.AsyncResult<
    { readonly commands: ReadonlyArray<SlashCommand> },
    E
  >
): ReadonlyArray<SlashCommand> =>
  AsyncResult.isSuccess(result) ? result.value.commands : NO_COMMANDS;

const handleHighlight = ComposerDef.update("MovedHighlight", ($, { step }) => {
  const shown = menuCommandsOf($.model, listedCommands($.queries.commands));

  return $.evolve({
    highlighted: wrappedIndex($.model.highlighted + step, shown.length),
  }).run(
    HtmlCommand.scrollIntoView(HighlightedCommand, () => Component.noop, {
      block: "nearest",
    })
  );
});

const handlePick = ComposerDef.update("PickedCommand", ($, { index }) => {
  const trigger = slashTriggerOf($.model.draft, $.model.caret);
  const shown = menuCommandsOf($.model, listedCommands($.queries.commands));
  const picked = Option.fromNullishOr(shown[index]);

  if (Option.isNone(trigger) || Option.isNone(picked)) {
    return $.model;
  }

  const applied = withCommand($.model.draft, trigger.value, picked.value);

  return $.evolve({
    draft: applied.text,
    caret: applied.caret,
    highlighted: 0,
    menuDismissed: true,
    requestId: $.model.inFlight ? $.model.requestId : Option.none(),
  }).run(
    HtmlCommand.focus(MessageField, () => Component.noop),
    HtmlCommand.select(MessageField, () => Component.noop, {
      start: applied.caret,
    })
  );
});

const handleRecall = ComposerDef.update("RecalledHistory", ($, { step }) => {
  const { history } = $.props;
  const index = recalledIndex(history.length, $.model.historyIndex, step);

  if (history.length === 0 || index === $.model.historyIndex) {
    return $.model;
  }

  const stash = $.model.historyIndex === -1 ? $.model.draft : $.model.stash;
  const text = index === -1 ? stash : (history[index] ?? "");

  return $.evolve({
    draft: text,
    caret: text.length,
    historyIndex: index,
    stash,
    menuDismissed: true,
  }).run(
    HtmlCommand.select(MessageField, () => Component.noop, {
      start: text.length,
    })
  );
});

interface SendActionsInput {
  readonly working: boolean;
  readonly hasDraft: boolean;
  readonly sending: boolean;
  readonly steer: boolean;
  readonly stopping: boolean;
  readonly stopRequested: boolean;
  readonly shortcut: SendShortcut;
}

const sendActions = (h: Html.H<ComposerMessage>, input: SendActionsInput) => {
  const { hasDraft, sending, shortcut, steer, working } = input;

  return h.div.class("flex shrink-0 items-center gap-1.5").children(
    working &&
      hasDraft &&
      Button(
        h,
        {
          ...buttonDefaults<ComposerMessage>(),
          size: "small",
          variant: "secondary",
          isBusy: sending && steer,
          isDisabled: sending,
          onPress: Option.some(ComposerMessage.PressedSteer()),
          label: Option.some(
            `Steer: send now, between the model's steps (${STEER_KEY[shortcut]})`
          ),
        },
        [Icon(h, "CornerDownLeft", "small"), "Steer"]
      ),
    (!working || hasDraft) &&
      Button(
        h,
        {
          ...buttonDefaults<ComposerMessage>(),
          size: "small",
          variant: "primary",
          isBusy: sending && !steer,
          isDisabled: !hasDraft || sending,
          onPress: Option.some(ComposerMessage.PressedSend()),
          label: working
            ? Option.some(
                `Queue: send when this turn ends (${QUEUE_KEY[shortcut]})`
              )
            : Option.none(),
        },
        [working ? "Queue" : "Send"]
      ),
    working &&
      Button(
        h,
        {
          ...buttonDefaults<ComposerMessage>(),
          size: "small",
          variant: hasDraft ? "secondary" : "danger",
          isBusy: input.stopping,
          isDisabled: input.stopRequested,
          onPress: Option.some(ComposerMessage.ClickedStop()),
        },
        [Icon(h, "Square", "small"), "Stop"]
      )
  );
};

export const ComposerNoDeps = ComposerDef.make({
  init: () => ({
    draft: "",
    caret: 0,
    highlighted: 0,
    menuDismissed: false,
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
  }),
  update: {
    UpdatedDraft: ($, { text, caret }) =>
      text === $.model.draft
        ? $.evolve({ caret })
        : $.evolve({
            draft: text,
            caret,
            highlighted: 0,
            menuDismissed: false,
            historyIndex: -1,
            requestId: $.model.inFlight ? $.model.requestId : Option.none(),
          }),
    PressedSend: sendAs(false),
    PressedSteer: sendAs(true),
    RecalledHistory: handleRecall,
    LoadedDraft: ($, { text }) =>
      $.model.draft === "" && !$.model.restored
        ? $.evolve({ draft: text, caret: text.length, restored: true })
        : $.evolve({ restored: true }),
    MovedHighlight: handleHighlight,
    PickedCommand: handlePick,
    DismissedMenu: ($) => $.evolve({ menuDismissed: true }),
    MintedRequest: proceed,
    PickedMode: handleMode,
    PickedModel: ($, { spec }) => $.evolve({ heroModel: spec }),
    ClickedStop: handleStop,
    MintedThread: handleMinted,
    LaunchedThread: handleLaunched,
    SentTurn: handleSent,
    FailedSend: handleFailedSend,
    SucceededChange: ($) => $.model,
    FailedChange: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  subscriptions: ($) => {
    const scope = composerScope($.props.target);

    return [
      draftLoad(scope),
      $.model.restored && draftSave(scope, $.model.draft),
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
    const modes =
      target._tag === "Thread"
        ? modesUnder(target.modeCeiling)
        : PERMISSION_MODES;
    const working = target._tag === "Thread" && target.working;
    const selectedModel = selectedModelOf(
      target,
      model.heroModel,
      h.props.modelLabel
    );
    const menuId = `composer-commands-${scope}`;
    const menuCommands = menuCommandsOf(
      model,
      listedCommands(h.queries.commands)
    );
    const menuOpen = menuCommands.length > 0;
    const highlighted = wrappedIndex(model.highlighted, menuCommands.length);
    const onSendKey = sendKey(h.props.sendShortcut, working);
    const hasDraft = model.draft.trim() !== "";
    const shortcut = h.props.sendShortcut;

    return h.form
      .attrs({ "data-slot": "composer", "aria-label": "Composer" })
      .class(
        classNames(
          "relative flex flex-col gap-1 rounded-(--radius-large) bg-surface-raised p-2 shadow-(--elevation-2)",
          FOCUS_WITHIN_RING
        )
      )
      .on("submit", ComposerMessage.PressedSend())
      .children(
        menuOpen &&
          SlashMenu(h, {
            id: menuId,
            commands: menuCommands,
            highlighted,
            highlightedRef: HighlightedCommand,
            onPick: (index) => ComposerMessage.PickedCommand({ index }),
          }),
        h.textarea
          .ref(MessageField)
          .attrs({
            "aria-label": "Message",
            "aria-describedby": hintId,
            "aria-autocomplete": "list",
            "aria-expanded": menuOpen ? "true" : "false",
            ...(menuOpen
              ? {
                  "aria-controls": menuId,
                  "aria-activedescendant": slashOptionId(menuId, highlighted),
                }
              : {}),
            placeholder: h.props.placeholder,
            rows: String(rowsFor(model.draft)),
          })
          .class(
            "field-sizing-content max-h-[40dvh] min-h-12 w-full resize-none overflow-y-auto bg-transparent px-2.5 pt-1.5 pb-1 text-ink-1 outline-none placeholder:text-ink-3",
            TYPE.body,
            TOUCH_INPUT_TEXT
          )
          .value(model.draft)
          .on("input", ({ value, selectionStart }) =>
            ComposerMessage.UpdatedDraft({
              text: value,
              caret: selectionStart ?? value.length,
            })
          )
          .on(
            "keydown",
            (key) =>
              (menuOpen
                ? menuKey(key, highlighted)
                : historyKey(
                    key,
                    model.draft,
                    model.historyIndex,
                    h.props.history.length
                  )) ?? onSendKey(key),
            { preventDefault: true }
          ),
        h.div
          .class("flex items-center justify-between gap-2 px-1 pt-0.5")
          .children(
            h.div.class("flex min-w-0 flex-1 items-center gap-1").children(
              ModelPickerNoDeps(h, {
                key: `model:${scope}`,
                props: {
                  selected: selectedModel,
                  fallbackLabel: h.props.modelLabel,
                  triggerLabel: "Choose model",
                  placement: "up",
                  showThinking: true,
                  excludeBridge: false,
                  allowClear: target._tag === "Hero",
                  readOnlyNote:
                    target._tag === "Thread"
                      ? Option.some(
                          "A thread keeps its model once started. Refresh the project thread or change Default model in Settings."
                        )
                      : Option.none(),
                },
                onEmit: {
                  Selected: ({ spec }) => ComposerMessage.PickedModel({ spec }),
                },
              }),
              h.label
                .class(
                  classNames(
                    "inline-flex h-7 shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-2 hover:bg-select-1 hover:text-ink-1",
                    TYPE.small,
                    WEIGHT_MEDIUM,
                    FEEDBACK_MOTION
                  )
                )
                .children(
                  Icon(h, "LockOpen", "small"),
                  h.select
                    .attrs({ "aria-label": "Permission mode", name: "mode" })
                    .class(
                      classNames(
                        "cursor-pointer bg-transparent pr-1 text-ink-2 outline-none hover:text-ink-1",
                        TYPE.small,
                        FOCUS_RING
                      )
                    )
                    .value(mode)
                    .on("change", ({ value }) =>
                      ComposerMessage.PickedMode({ value })
                    )
                    .children(
                      modes.map((option) =>
                        h.option
                          .key(option)
                          .attr("value", option)
                          .selected(option === mode)
                          .class("bg-surface-overlay text-ink-1")
                          .children(modeWord(option))
                      )
                    )
                ),
              h.span
                .attr("data-slot", "workspace-label")
                .class(
                  "hidden min-w-0 items-center gap-1 px-1.5 font-(family-name:--font-code) text-ink-3 sm:inline-flex",
                  TYPE.micro
                )
                .children(
                  Icon(h, "GitBranch", "small"),
                  h.span.class("truncate").children(h.props.workspaceLabel)
                )
            ),
            h.span
              .attr("id", hintId)
              .class("sr-only")
              .children(
                working ? WORKING_HINT[shortcut] : SHORTCUT_HINT[shortcut]
              ),
            sendActions(h, {
              working,
              hasDraft,
              sending,
              steer: model.steer,
              stopping,
              stopRequested: target._tag === "Thread" && target.stopRequested,
              shortcut,
            })
          ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("px-2 pt-1 text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
