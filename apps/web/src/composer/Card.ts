import { Option, Predicate } from "effect";
import { Component, Mount, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Message as AttachmentsMessage } from "../attachments/Message.ts";
import type * as Attachments from "../attachments/Model.ts";
import { AttachmentPaste } from "../attachments/Paste.ts";
import { hasAttachments } from "../attachments/Update.ts";
import { ATTACH_DROP_ACCEPTS, AttachmentTray } from "../attachments/View.ts";
import type { Child } from "../ui/Child.ts";
import { TYPE } from "../ui/Classes.ts";
import { X } from "../ui/Phosphor.ts";
import {
  BODY_CLASS,
  BOX_CLASS,
  DRAWER_CLASS,
  PROMPT_FIELD_CLASS,
  PROMPT_MARK_CLASS,
  PROMPT_ROW_CLASS,
  SHELL_CLASS,
  SMALL_ICON_BUTTON_CLASS,
  TEXT_BUTTON_CLASS,
} from "./Classes.ts";
import { activeDraft, draftKey, isDraftTarget, shownNotice } from "./Drafts.ts";
import { editorView } from "./Editor.ts";
import { actionsView, footerView } from "./FooterView.ts";
import { icon } from "./Icon.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { queuedInputs } from "./Queue.ts";
import type { QueuedInput } from "./Queue.ts";
import { MENU_LIST_ID, menuContents, menuOptionId } from "./TriggerMenu.ts";
import { triggerMenuView } from "./TriggerMenuView.ts";
import { isThreadRunning } from "./Update.ts";

type H = Html.H<Message>;

const Popovers = Component.lazy("ComposerPopovers", async () => {
  const loaded = await import("./Popovers.ts");

  return loaded.PopoverComponent;
});

export const preloadPopovers = async (): Promise<void> => {
  await Popovers.preload();
};

const relay = (message: Message): Message => message;

const draftHasAttachments = (
  model: Model,
  attachments: Attachments.Model
): boolean =>
  Option.exists(draftKey(model), (key) => hasAttachments(attachments, key));

const queuedRow = (input: QueuedInput, h: H) =>
  h.li
    .key(String(input.submissionId))
    .attrs({ "data-testid": "composer-queued-input", "data-mode": input.mode })
    .class(
      `flex min-w-0 items-center gap-(--space-2) px-(--space-3) text-ink-1 ${TYPE.ui}`
    )
    .children(
      h.span
        .class(`shrink-0 text-ink-3 ${TYPE.small}`)
        .children(input.mode === "steer" ? "Steer" : "Queued"),
      h.span.class("min-w-0 flex-1 truncate").children(input.text),
      h.button
        .attrs({ type: "button", "aria-label": "Cancel queued message" })
        .class(SMALL_ICON_BUTTON_CLASS)
        .on(
          "click",
          Message.ClickedWithdraw({ submissionId: input.submissionId })
        )
        .children(icon(h, X, "x", ""))
    );

const queueView = (model: Model, h: H) => {
  const queued = queuedInputs(model.context.inbox);

  if (queued.length === 0) {
    return null;
  }

  return h.div
    .attrs({
      "data-composer-banner-surface": "attached",
      "data-testid": "composer-queue",
    })
    .class(DRAWER_CLASS)
    .children(
      h.div
        .class(
          "flex items-center justify-between px-(--space-3) pt-(--space-1)"
        )
        .children(
          h.span
            .class(`text-ink-3 ${TYPE.small}`)
            .children(
              queued.length === 1 ? "1 queued" : `${queued.length} queued`
            ),
          h.button
            .attrs({ type: "button", "data-testid": "composer-clear-queue" })
            .class(TEXT_BUTTON_CLASS)
            .on("click", Message.ClickedStop({ clearQueue: true }))
            .children("Clear queue")
        ),
      h.ul
        .class("flex flex-col")
        .children(...queued.map((input) => queuedRow(input, h)))
    );
};

const noticeView = (model: Model, h: H) =>
  Option.match(shownNotice(model), {
    onNone: () => null,
    onSome: (text) =>
      h.p
        .attrs({ role: "status", "data-testid": "composer-notice" })
        .class(`px-(--space-4) text-ink-2 ${TYPE.small}`)
        .children(text),
  });

const editor = (
  model: Model,
  attachments: Attachments.Model,
  h: H,
  autofocus: boolean
) => {
  const menu = menuContents(model);

  return editorView(
    {
      text: activeDraft(model).text,
      placeholder: !draftHasAttachments(model, attachments),
      flags: {
        menuOpen: Option.isSome(menu),
        isDraft: isDraftTarget(model),
        isRunning: isThreadRunning(model),
        isMac: model.isMac,
        softKeyboardOpen: model.softKeyboardOpen,
        sendShortcut: model.settings.sendShortcut,
      },
      menuListId: Option.map(menu, () => MENU_LIST_ID),
      activeOptionId: Option.map(
        Option.flatMap(menu, (contents) => contents.activeId),
        menuOptionId
      ),
    },
    h,
    autofocus
  );
};

export interface CardInputs {
  readonly attachments: Attachments.Model;
  readonly contextStrip: Child<Message>;
  readonly autofocus?: boolean;
}

export const cardView = (model: Model, inputs: CardInputs, h: H) =>
  h.div
    .attrs({
      "data-slot": "composer-shell",
      "data-with-context": inputs.contextStrip === null ? undefined : "true",
    })
    .on(
      "keydown",
      ({ key }) =>
        Option.isSome(model.popover) && key === "Escape"
          ? Message.ClosedPopover()
          : undefined,
      { preventDefault: true }
    )
    .class("relative")
    .children(
      Option.isSome(model.popover)
        ? Popovers(h, {
            props: { composer: model },
            onEmit: relay,
            fallback: (status) =>
              Predicate.isTagged(status, "Failure")
                ? h.div
                    .attrs({
                      role: "alert",
                      "data-testid": "composer-popover-failed",
                    })
                    .class(
                      `mb-(--space-2) flex items-center justify-between gap-(--space-2) rounded-(--radius-medium) border border-stroke-1 bg-surface-raised px-(--space-3) py-(--space-2) text-ink-2 ${TYPE.small}`
                    )
                    .children(
                      "The composer's menu could not load. Open it again to try again.",
                      h.button
                        .attrs({
                          type: "button",
                          "aria-label": "Close menu",
                        })
                        .class(SMALL_ICON_BUTTON_CLASS)
                        .on("click", Message.ClosedPopover())
                        .children(icon(h, X, "x", ""))
                    )
                : View.text(""),
          })
        : null,
      triggerMenuView(model, h),
      h.form
        .attr("data-chat-composer-form", "true")
        .class(SHELL_CLASS)
        .dropTarget({ accepts: ATTACH_DROP_ACCEPTS })
        .on("drop", ({ files }) =>
          Message.HandedToAttachments({
            message: AttachmentsMessage.DroppedFiles({ files }),
          })
        )
        .onMount(
          AttachmentPaste().pipe(
            Mount.map((message) => Message.HandedToAttachments({ message }))
          )
        )
        .children(
          h.div
            .attr("data-slot", "composer-banner-attachment")
            .children(queueView(model, h)),
          h.div
            .attrs({
              "data-chat-composer-main-surface": "true",
              "data-chat-composer-surface": "true",
              "data-chat-composer-mobile-collapsed": "false",
              "data-slot": "field-shell",
            })
            .class(BOX_CLASS)
            .children(
              h.div
                .attr("data-chat-composer-body", "true")
                .class(BODY_CLASS)
                .children(
                  h.div
                    .attrs({ role: "status", "aria-atomic": "true" })
                    .class("sr-only"),
                  AttachmentTray(h, { props: { draftKey: draftKey(model) } }),
                  h.div
                    .attr("data-chat-composer-prompt-line", "true")
                    .class(PROMPT_ROW_CLASS)
                    .children(
                      h.span
                        .attr("aria-hidden", "true")
                        .class(PROMPT_MARK_CLASS)
                        .children("\u203A"),
                      h.div
                        .class(PROMPT_FIELD_CLASS)
                        .children(
                          editor(
                            model,
                            inputs.attachments,
                            h,
                            inputs.autofocus ?? false
                          )
                        ),
                      actionsView(model, inputs.attachments, h)
                    )
                ),
              noticeView(model, h),
              footerView(model, inputs.contextStrip, h)
            )
        )
    );
