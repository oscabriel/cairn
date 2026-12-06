import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { buttonDefaults, button } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import { TYPE } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph } from "../ui/Glyph.ts";
import { shortcut } from "../ui/Kbd.ts";
import { MessageSquareDashed, Trash2 } from "../ui/Phosphor.ts";
import { sheetDefaults } from "../ui/Sheet.ts";
import type { SheetConfig } from "../ui/Sheet.ts";
import { Message } from "./Message.ts";
import type { ScratchState } from "./Model.ts";

const SCRATCH_ID = "scratch-overlay";

export const scratchSheet = <M, R = never>(
  headerExtras: ReadonlyArray<Child<M, R>>
): SheetConfig<M, R> => ({
  ...sheetDefaults<M>(SCRATCH_ID, "Scratch"),
  kind: "thread",
  layout: "fill",
  headerExtras,
  closeLabel: "Hide the scratch thread",
  attributes: { "data-testid": "scratch-overlay" },
  scrimAttributes: { "data-testid": "scratch-scrim" },
  closeAttributes: { "data-testid": "scratch-close" },
});

export const scratchBody = <M, R = never>(
  h: Html.H<M>,
  transcript: Option.Option<Child<M, R>>
) =>
  h.div
    .attr("data-testid", "scratch-body")
    .class("flex min-h-0 flex-1 flex-col")
    .children(
      Option.match(transcript, {
        onSome: (each): Child<M, R> => each,
        onNone: () =>
          h.div
            .attr("data-testid", "scratch-empty")
            .class(
              classNames(
                "flex flex-1 flex-col items-center justify-center gap-(--space-2) px-(--space-6) text-center text-ink-2",
                TYPE.ui
              )
            )
            .children(
              h.span
                .class("text-ink-3")
                .children(
                  glyph(
                    h,
                    MessageSquareDashed,
                    "message-square-dashed",
                    "large"
                  )
                ),
              h.p
                .class("max-w-md")
                .children(
                  "A thread with no project, for a one-off question. It runs in a throwaway folder, and Clear deletes it."
                )
            ),
      })
    );

export const scratchHeadExtras = (
  h: Html.H<Message>,
  scratch: ScratchState,
  keys: ReadonlyArray<string>
) =>
  h.div
    .class("flex min-w-0 shrink items-center gap-(--space-2) text-ink-3")
    .children(
      h.span
        .class(classNames("min-w-0 truncate max-md:hidden", TYPE.small))
        .children("no project · cleared when you clear it"),
      h.span
        .class(
          classNames(
            "inline-flex items-center gap-(--space-1) whitespace-nowrap pointer-coarse:hidden max-md:hidden",
            TYPE.small
          )
        )
        .children(shortcut(h, keys), "to hide"),
      button(
        h,
        {
          ...buttonDefaults<Message>(),
          variant: "ghost",
          size: "small",
          onClick: Option.some(Message.ClickedClearScratch()),
          isDisabled: Option.isNone(scratch.threadId),
          isBusy: scratch.isBusy,
          ariaLabel: Option.some(
            "Clear: delete the scratch thread and its folder"
          ),
          attributes: { "data-testid": "scratch-clear" },
        },
        [glyph(h, Trash2, "trash-2", "small"), "Clear"]
      )
    );
