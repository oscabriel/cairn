import type { ThreadId } from "@cairn/protocol/Ids";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { buttonClass, buttonDefaults } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import { TYPE, WEIGHT_STRONG } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph, statusGlyph } from "../ui/Glyph.ts";
import { iconButton } from "../ui/IconButton.ts";
import { Menu, MessageSquareDashed, RotateCw } from "../ui/Phosphor.ts";
import { TONE_TEXT } from "../ui/Tone.ts";
import { withTooltip } from "../ui/Tooltip.ts";
import type { RowStatus } from "./Derived.ts";
import { manageItem, menuAnchor } from "./Manage.ts";
import { Message } from "./Message.ts";
import { ManageAction, MenuTarget } from "./Model.ts";

export interface HeaderContent {
  readonly title: string;
  readonly role: Option.Option<string>;
  readonly status: Option.Option<RowStatus>;
  readonly canRefresh: boolean;
  readonly menu: Option.Option<{
    readonly threadId: ThreadId;
    readonly isOpen: boolean;
  }>;
  readonly scratchHint: string;
}

export const chatHeaderBand = <M, R = never>(
  h: Html.H<M>,
  parts: ReadonlyArray<Child<M, R>>
) =>
  h.header
    .attr("data-chat-header", "true")
    .attr("data-testid", "next-chat-header")
    .class(
      "@container/chat-header flex h-14 min-h-14 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 bg-surface-ground ps-(--space-2) pe-(--space-2) md:ps-(--space-5) md:pe-(--space-3)"
    )
    .children(...parts);

export const headerLead = (h: Html.H<Message>, content: HeaderContent) =>
  h.div.class("flex min-w-0 flex-1 items-center gap-(--space-2)").children(
    h.span.class("md:hidden").children(
      iconButton(
        h,
        {
          ...buttonDefaults<Message>(),
          variant: "ghost",
          label: "Toggle main sidebar",
          onClick: Option.some(Message.ClickedOpenSheet()),
        },
        glyph(h, Menu, "menu", "regular")
      )
    ),
    h.h1
      .attr("data-testid", "next-header-title")
      .attr("data-slot", "workspace-breadcrumb-text")
      .class(
        classNames("min-w-0 truncate text-ink-1", TYPE.body, WEIGHT_STRONG)
      )
      .children(content.title),
    Option.match(content.role, {
      onNone: () => null,
      onSome: (role) =>
        h.span
          .attr("data-testid", "next-header-role")
          .class(
            classNames(
              "min-w-0 shrink truncate text-ink-3 max-sm:hidden",
              TYPE.small
            )
          )
          .children(role),
    }),
    h.span.class("flex-1"),
    Option.match(content.status, {
      onNone: () => null,
      onSome: (row) =>
        h.span
          .attr("data-testid", "next-header-status")
          .class(
            classNames(
              "inline-flex shrink-0 items-center gap-(--space-1-5) whitespace-nowrap max-sm:hidden",
              TONE_TEXT[row.status.tone],
              TYPE.small
            )
          )
          .children(
            h.span
              .class("inline-flex")
              .children(statusGlyph(h, row.status.mark, "regular")),
            h.span.children(row.status.word)
          ),
    })
  );

const namedAction = (
  h: Html.H<Message>,
  config: {
    readonly word: string;
    readonly label: string;
    readonly testId: string;
    readonly message: Message;
    readonly icon: Child<Message>;
  }
) =>
  withTooltip(
    h,
    h.button
      .attr("type", "button")
      .attr("data-slot", "button")
      .attr("data-testid", config.testId)
      .attr("aria-label", config.label)
      .on("click", config.message)
      .class(
        classNames(
          buttonClass("ghost", "regular"),
          "@max-3xl/chat-header:w-9 @max-3xl/chat-header:px-0"
        )
      )
      .children(
        config.icon,
        h.span
          .attr("data-slot", "header-action-word")
          .class("hidden @3xl/chat-header:inline")
          .children(config.word)
      ),
    config.label,
    "end"
  );

export const headerActions = (h: Html.H<Message>, content: HeaderContent) =>
  h.div.class("flex shrink-0 items-center gap-(--space-1)").children(
    content.canRefresh
      ? namedAction(h, {
          word: "Refresh",
          label: "Refresh: start a new project thread and archive this one",
          testId: "refresh-project-thread",
          message: Message.ClickedRefresh(),
          icon: glyph(h, RotateCw, "rotate-cw", "regular"),
        })
      : null,
    Option.match(content.menu, {
      onNone: () => null,
      onSome: ({ isOpen, threadId }) =>
        menuAnchor(h, {
          target: MenuTarget.Thread({ threadId }),
          label: "Thread actions",
          testId: "thread-menu",
          isOpen,
          items: [
            manageItem(
              h,
              "Rename thread",
              ManageAction.RenameThread({ threadId })
            ),
          ],
        }),
    }),
    namedAction(h, {
      word: "Scratch",
      label: `Scratch thread (${content.scratchHint})`,
      testId: "open-scratch",
      message: Message.ClickedScratchButton(),
      icon: glyph(h, MessageSquareDashed, "message-square-dashed", "regular"),
    })
  );
