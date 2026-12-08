import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  DEFAULT_PERMISSION_MODE,
  DEFAULT_WARN_PERCENT,
  PermissionMode,
  Permissions,
} from "@cairn/domain/Types";
import { Match, Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { Chip } from "../../kit/Chip.ts";
import {
  classNames,
  FOCUS_WITHIN_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SubmitTurn } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import {
  callFailureText,
  commandFailureText,
  modeWord,
  PERMISSION_MODES,
} from "../Describe.ts";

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
  UpdatedDraft: { text: Schema.String },
  PressedSend: {},
  PickedMode: { value: Schema.String },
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
  heroMode: PermissionMode,
  error: Schema.Option(Schema.String),
  inFlight: Schema.Boolean,
  requestId: Schema.Option(Schema.String),
  launched: Schema.Option(ThreadId),
});

export type ComposerModel = typeof ComposerModel.Type;

const ComposerDef = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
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
          model: Option.none(),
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

export const sendKey =
  (shortcut: SendShortcut) =>
  (key: {
    readonly key: string;
    readonly shift: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
    readonly composing: boolean;
  }): ComposerMessage | undefined => {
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

export const ComposerNoDeps = ComposerDef.make({
  init: () => ({
    draft: "",
    heroMode: DEFAULT_PERMISSION_MODE,
    error: Option.none(),
    inFlight: false,
    requestId: Option.none(),
    launched: Option.none(),
  }),
  update: {
    UpdatedDraft: ($, { text }) =>
      text === $.model.draft
        ? $.model
        : $.evolve({
            draft: text,
            requestId: $.model.inFlight ? $.model.requestId : Option.none(),
          }),
    PressedSend: handleSend,
    MintedRequest: proceed,
    PickedMode: handleMode,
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
    const hintId = `composer-hint-${composerScope(target)}`;
    const stopping = h.isRunning(CairnUi.RequestStop);
    const mode =
      target._tag === "Thread" ? target.permissions.mode : model.heroMode;
    const modes =
      target._tag === "Thread"
        ? modesUnder(target.modeCeiling)
        : PERMISSION_MODES;
    const working = target._tag === "Thread" && target.working;

    return h.form
      .attrs({ "data-slot": "composer", "aria-label": "Composer" })
      .class(
        classNames(
          "flex flex-col gap-(--space-2) rounded-(--radius-medium) border border-stroke-2 bg-surface-raised p-(--space-2)",
          FOCUS_WITHIN_RING
        )
      )
      .on("submit", ComposerMessage.PressedSend())
      .children(
        h.textarea
          .attrs({
            "aria-label": "Message",
            "aria-describedby": hintId,
            placeholder: h.props.placeholder,
            rows: "3",
          })
          .class(
            "min-h-16 w-full resize-none bg-transparent px-(--space-2) py-(--space-1) text-ink-1 outline-none placeholder:text-ink-3",
            TYPE.body
          )
          .value(model.draft)
          .on("input", ({ value }) =>
            ComposerMessage.UpdatedDraft({ text: value })
          )
          .on("keydown", sendKey(h.props.sendShortcut), {
            preventDefault: true,
          }),
        h.div.class("flex flex-wrap items-center gap-(--space-2)").children(
          Chip(h, "accent", {
            glyph: Option.some(Icon(h, "Bot", "small")),
            label: h.props.modelLabel,
            count: Option.none(),
          }),
          h.span
            .attr("data-slot", "workspace-label")
            .class(
              "inline-flex min-w-0 items-center gap-(--space-1) text-ink-3",
              TYPE.small
            )
            .children(
              Icon(h, "GitBranch", "small"),
              h.span.class("truncate").children(h.props.workspaceLabel)
            ),
          h.label
            .class(
              "inline-flex items-center gap-(--space-1) text-ink-2",
              TYPE.small,
              WEIGHT_MEDIUM
            )
            .children(
              "Mode",
              h.select
                .attrs({ "aria-label": "Permission mode", name: "mode" })
                .class(
                  "rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-(--space-1) py-(--space-0-5) text-ink-1",
                  TYPE.small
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
                      .children(modeWord(option))
                  )
                )
            ),
          h.span
            .attr("id", hintId)
            .class("ms-auto text-ink-3", TYPE.micro)
            .children(SHORTCUT_HINT[h.props.sendShortcut]),
          working &&
            Button(
              h,
              {
                ...buttonDefaults<ComposerMessage>(),
                size: "small",
                variant: "danger",
                isBusy: stopping,
                isDisabled: target._tag === "Thread" && target.stopRequested,
                onPress: Option.some(ComposerMessage.ClickedStop()),
              },
              ["Stop"]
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
        ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
