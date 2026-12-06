// The composer's status line and its prompt line's actions (plan look track L7), as Ink drew them
// (the user, 2026-11-14). The status line sits under the prompt line's hairline, in the code face
// and lower case: the model tag, with its provider's mark, naming the model shortly and its thinking
// level ("opus 5.5 · high") and opening the one picker that sets both (providers on a rail, the
// models, the thinking levels in their own band), then the runtime mode, whose label the measured
// layout (`composer/Footer.ts`'s `MeasureFooter` and client-logic's `FooterLayout.ts`) drops to its
// glyph when the line is tight, then the context strip (the checkout and the branch) at its end.
// The actions close the prompt line: the paperclip and the send button, an enter key in the ink
// (Stop while a run works with nothing typed). The plan meter lives on the settings page and the
// thread's usage, not here.
//
// The hooks the judges and the measurement read are classic's: `data-chat-composer-*`,
// `data-chat-provider-model-picker(-label)`, `data-resting-block`, `data-composer-control-label`,
// `data-composer-shortcut` and the test ids.

import { shouldUseCompactComposerFooter } from "@cairn/client-logic/FooterLayout";
import { runtimeModePresentation } from "@cairn/client-logic/RuntimeMode";
import type { RuntimeModeIcon } from "@cairn/client-logic/RuntimeMode";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { Message as AttachmentsMessage } from "../attachments/Message.ts";
import type * as Attachments from "../attachments/Model.ts";
import { hasAttachments } from "../attachments/Update.ts";
import { ATTACH_ACCEPT } from "../attachments/View.ts";
import type { Child } from "../ui/Child.ts";
import { stopGlyph } from "../ui/Glyph.ts";
import {
  ChevronDown,
  CornerDownLeft,
  CornerUpRight,
  ListPlus,
  Lock,
  LockOpen,
  Paperclip,
  PenLine,
  Sparkles,
} from "../ui/Phosphor.ts";
import {
  ACTIONS_CLASS,
  ATTACH_CLASS,
  ATTACH_INPUT_CLASS,
  BLOCK_CLASS,
  CONTROLS_CLASS,
  FOOTER_CLASS,
  PILL_CARET_CLASS,
  PILL_CLASS,
  ROUND_ACTION_CLASS,
} from "./Classes.ts";
import { activeDraft, draftKey, runtimeModeOf } from "./Drafts.ts";
import { MeasureFooter } from "./Footer.ts";
import { icon } from "./Icon.ts";
import type { IconNode } from "./Icon.ts";
import { Message } from "./Message.ts";
import { Popover } from "./Model.ts";
import type { Model } from "./Model.ts";
import {
  modelLabel,
  pillLabel,
  providerLabel,
  resolvedModel,
} from "./Models.ts";
import { providerMark } from "./ProviderMark.ts";
import { isThreadRunning } from "./Update.ts";

type H = Html.H<Message>;

const RUNTIME_ICONS: Readonly<Record<RuntimeModeIcon, IconNode>> = {
  lock: Lock,
  "pen-line": PenLine,
  sparkles: Sparkles,
  "lock-open": LockOpen,
};

const isOpen = (model: Model, tag: Popover["_tag"]): boolean =>
  Option.exists(model.popover, (popover) => popover._tag === tag);

const controlIcon = (h: H, node: IconNode, name: string) =>
  icon(h, node, name, "", "composer-control-icon");

const controlLabel = (h: H, text: string, iconOnly: boolean) =>
  h.span
    .attr("data-composer-control-label", "true")
    .class(iconOnly ? "sr-only" : "min-w-0 truncate")
    .children(text);

/** One foldable block: a hidden block stays drawn (invisible) so it can be measured. */
const block = (
  h: H,
  name: string,
  hidden: boolean,
  iconOnly: boolean,
  content: ReadonlyArray<Child<Message>>
) =>
  h.div
    .key(name)
    .attrs({
      "data-resting-block": name,
      "data-composer-block-icon-only": String(iconOnly),
      "data-composer-block-hidden": String(hidden),
      "aria-hidden": hidden ? "true" : undefined,
      inert: hidden ? "" : undefined,
    })
    .class(
      hidden
        ? `${BLOCK_CLASS} pointer-events-none invisible absolute`
        : BLOCK_CLASS
    )
    .children(...content);

/** A tag's caret: it opens a menu. */
const caret = (h: H) => icon(h, ChevronDown, "chevron-down", PILL_CARET_CLASS);

const pickerButton = (model: Model, h: H) =>
  h.button
    .attrs({
      type: "button",
      "data-chat-provider-model-picker": "true",
      "data-slot": "popover-trigger",
      "aria-haspopup": "dialog",
      "aria-expanded": isOpen(model, "ModelPicker") ? "true" : "false",
      title: modelLabel(model),
      "data-composer-shortcut": "composer.effort",
    })
    .class(`${PILL_CLASS} min-w-13 shrink`)
    .on("click", () =>
      Message.OpenedPopover({
        popover: Popover.ModelPicker({
          query: "",
          highlighted: Option.none(),
          provider: Option.none(),
        }),
      })
    )
    .children(
      Option.match(resolvedModel(model), {
        // No model yet: an empty square holds the pill's shape until the catalog loads.
        onNone: () =>
          h.span.attr("aria-hidden", "true").class("size-4 shrink-0"),
        onSome: (ref) =>
          providerMark(h, ref.provider, providerLabel(ref.provider), "size-4"),
      }),
      h.span
        .attr("data-chat-provider-model-picker-label", "true")
        .class("min-w-0 flex-1 truncate")
        .children(pillLabel(model)),
      caret(h)
    );

const modeBlock = (model: Model, hidden: boolean, iconOnly: boolean, h: H) => {
  const presentation = runtimeModePresentation[runtimeModeOf(model)];

  return block(h, "mode", hidden, iconOnly, [
    h.button
      .attrs({
        type: "button",
        role: "combobox",
        "aria-haspopup": "listbox",
        "aria-expanded": isOpen(model, "RuntimeMode") ? "true" : "false",
        "aria-label": "Runtime mode",
        "data-composer-shortcut": "composer.mode",
      })
      .class(PILL_CLASS)
      .on("click", () =>
        Message.OpenedPopover({ popover: Popover.RuntimeMode() })
      )
      .children(
        controlIcon(h, RUNTIME_ICONS[presentation.icon], presentation.icon),
        controlLabel(h, presentation.label, iconOnly),
        iconOnly ? null : caret(h)
      ),
  ]);
};

const stopButton = (h: H) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": "Stop generation",
      "data-testid": "composer-stop",
    })
    .class(ROUND_ACTION_CLASS)
    .on("click", () => Message.ClickedStop({ clearQueue: false }))
    .children(stopGlyph(h));

/** What the send button says, and the glyph it draws while a run works. */
interface SendLook {
  readonly label: string;
  readonly busyIcon: Option.Option<"queue" | "steer">;
}

const sendLook = (model: Model): SendLook => {
  if (!isThreadRunning(model)) {
    return { label: "Submit message", busyIcon: Option.none() };
  }

  return model.settings.followUpBehavior === "queue"
    ? { label: "Queue message", busyIcon: Option.some("queue") }
    : { label: "Steer message", busyIcon: Option.some("steer") };
};

const sendButton = (model: Model, hasContent: boolean, h: H) => {
  const look = sendLook(model);

  return h.button
    .attrs({
      type: "button",
      "aria-label": look.label,
      "data-testid": "composer-send",
    })
    .disabled(!hasContent)
    .class(ROUND_ACTION_CLASS)
    .on("click", () => Message.ClickedSend({ alternate: false }))
    .children(
      Option.match(look.busyIcon, {
        onNone: () => icon(h, CornerDownLeft, "corner-down-left", "size-4"),
        onSome: (kind) =>
          kind === "queue"
            ? icon(h, ListPlus, "list-plus", "size-4")
            : icon(h, CornerUpRight, "corner-up-right", "size-4"),
      })
    );
};

/** The paperclip: a label whose file input covers it, so the input is what a finger hits. */
const attachButton = (h: H) =>
  h.label
    .attrs({ "data-slot": "field-shell", title: "Attach files" })
    .class(ATTACH_CLASS)
    .children(
      // In a span, so the look rules do not read the paperclip as a field's leading glyph.
      h.span.class("contents").children(icon(h, Paperclip, "paperclip", "")),
      h.input
        .attrs({
          type: "file",
          multiple: "",
          accept: ATTACH_ACCEPT,
          "aria-label": "Attach files",
        })
        .class(ATTACH_INPUT_CLASS)
        .value("")
        .on("change", ({ files }) =>
          Message.HandedToAttachments({
            message: AttachmentsMessage.PickedFiles({ files }),
          })
        )
    );

/** Whether the open draft holds something to send: text, or attachments in its tray. */
const draftHasContent = (
  model: Model,
  attachments: Attachments.Model
): boolean =>
  // The tray is what the user sees; a draft's saved ids alone are not content.
  activeDraft(model).text.trim().length > 0 ||
  Option.exists(draftKey(model), (key) => hasAttachments(attachments, key));

/** The prompt line's actions: the paperclip, then send (Stop while a run works, nothing typed). */
export const actionsView = (
  model: Model,
  attachments: Attachments.Model,
  h: H
) => {
  const hasContent = draftHasContent(model, attachments);

  return h.div
    .attrs({
      "data-chat-composer-actions": "right",
      "data-chat-composer-primary-actions-compact": "false",
    })
    .class(ACTIONS_CLASS)
    .children(
      attachButton(h),
      h.span
        .attr("data-slot", "tooltip-trigger")
        .class("inline-flex")
        .children(
          isThreadRunning(model) && !hasContent
            ? stopButton(h)
            : sendButton(model, hasContent, h)
        )
    );
};

/** The status line: the model tag and the mode, then `contextStrip` at its end. */
export const footerView = (
  model: Model,
  contextStrip: Child<Message>,
  h: H
) => {
  const { layout, width } = model.footer;

  const compact = shouldUseCompactComposerFooter(width, isThreadRunning(model));

  // The mode is the one measured block. It is never folded away: past icon-only there is nothing
  // left to fold it into, and the tag truncates instead.
  const modeIconOnly = layout.iconOnlyCount > 0 || layout.hiddenCount > 0;

  return h.div
    .attrs({
      "data-chat-composer-footer": "true",
      "data-chat-composer-footer-compact": String(compact),
    })
    .class(FOOTER_CLASS)
    .onMount(MeasureFooter())
    .children(
      h.div
        .attrs({
          "data-chat-composer-controls": "left",
          "data-chat-composer-footer-controls": "true",
          "data-resting-controls-visible": String(layout.visible),
        })
        .class(layout.visible ? CONTROLS_CLASS : `${CONTROLS_CLASS} invisible`)
        .children(
          pickerButton(model, h),
          modeBlock(model, false, modeIconOnly, h)
        ),
      contextStrip
    );
};
