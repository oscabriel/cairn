import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  DEFAULT_PERMISSION_MODE,
  DEFAULT_WARN_PERCENT,
  ModelSpec,
  PermissionMode,
  Permissions,
} from "@cairn/domain/Types";
import { Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_WITHIN_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SlashCommandsQuery, SubmitTurn } from "../../queries/BrainCommands.ts";
import type { CommandScope, SlashCommand } from "../../queries/BrainWire.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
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
});

export type ComposerMessage = typeof ComposerMessage.Type;

export const ComposerEvents = UiSchema.TaggedEnum({
  Launching: { threadId: ThreadId },
  Sent: { threadId: ThreadId, launched: Schema.Boolean },
});

export const ComposerProps = Schema.Struct({
  brainId: BrainId,
  target: ComposerTarget,
  sendShortcut: SendShortcut,
  modelLabel: Schema.String,
  workspaceLabel: Schema.String,
  placeholder: Schema.String,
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
  requestId: string
) =>
  SubmitTurn.make({
    brainId,
    threadId,
    text,
    requestId: RequestId.make(requestId),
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
      submitted(props.brainId, threadId, text, requestId),
    Hero: () =>
      Option.match(model.launched, {
        onSome: (threadId) =>
          submitted(props.brainId, threadId, text, requestId),
        onNone: mintThread,
      }),
  });
};

const proceed = ComposerDef.update("MintedRequest", ($, { requestId }) =>
  $.evolve({ requestId: Option.some(requestId) }).run(
    nextStep($.props, $.model, requestId)
  )
);

const handleSend = ComposerDef.update("PressedSend", ($) => {
  const text = $.model.draft.trim();

  if (text === "" || $.model.inFlight) {
    return $.model;
  }

  const next = $.evolve({ error: Option.none(), inFlight: true });

  return Option.match($.model.requestId, {
    onSome: (requestId) => next.run(nextStep($.props, $.model, requestId)),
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
          submitted($.props.brainId, threadId, $.model.draft.trim(), requestId)
        ),
    });
  }
);

const handleSent = ComposerDef.update("SentTurn", ($, { threadId }) =>
  $.evolve({
    draft: "",
    inFlight: false,
    requestId: Option.none(),
    launched: Option.none(),
  }).emit(
    ComposerEvents.Sent({ threadId, launched: $.props.target._tag === "Hero" })
  )
);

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
  (shortcut: SendShortcut) =>
  (key: PressedKey): ComposerMessage | undefined => {
    if (key.key !== "Enter" || key.composing) {
      return undefined;
    }

    if (shortcut === "enter") {
      return key.shift ? undefined : ComposerMessage.PressedSend();
    }

    return key.ctrl || key.meta ? ComposerMessage.PressedSend() : undefined;
  };

const modesUnder = (ceiling: PermissionMode): ReadonlyArray<PermissionMode> =>
  PERMISSION_MODES.slice(0, PERMISSION_MODES.indexOf(ceiling) + 1);

const SHORTCUT_HINT: Readonly<Record<SendShortcut, string>> = {
  enter: "Enter sends, Shift+Enter breaks the line",
  "mod-enter": "Ctrl+Enter or Cmd+Enter sends",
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
            requestId: $.model.inFlight ? $.model.requestId : Option.none(),
          }),
    PressedSend: handleSend,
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
    FailedSend: ($, { reason }) =>
      $.evolve({ error: Option.some(reason), inFlight: false }),
    SucceededChange: ($) => $.model,
    FailedChange: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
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
    const onSendKey = sendKey(h.props.sendShortcut);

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
            rows: "2",
          })
          .class(
            "min-h-12 w-full resize-none bg-transparent px-2.5 pt-1.5 pb-1 text-ink-1 outline-none placeholder:text-ink-3",
            TYPE.body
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
              (menuOpen ? menuKey(key, highlighted) : undefined) ??
              onSendKey(key),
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
              .children(SHORTCUT_HINT[h.props.sendShortcut]),
            h.div.class("flex shrink-0 items-center gap-1.5").children(
              working &&
                Button(
                  h,
                  {
                    ...buttonDefaults<ComposerMessage>(),
                    size: "small",
                    variant: "danger",
                    isBusy: stopping,
                    isDisabled:
                      target._tag === "Thread" && target.stopRequested,
                    onPress: Option.some(ComposerMessage.ClickedStop()),
                  },
                  [Icon(h, "Square", "small"), "Stop"]
                ),
              Button(
                h,
                {
                  ...buttonDefaults<ComposerMessage>(),
                  size: "small",
                  variant: "primary",
                  isBusy: sending,
                  isDisabled: model.draft.trim() === "" || sending,
                  onPress: Option.some(ComposerMessage.PressedSend()),
                },
                ["Send"]
              )
            )
          ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("px-2 pt-1 text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
