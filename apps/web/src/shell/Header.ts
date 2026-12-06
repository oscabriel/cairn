// The chat header in the new look: on a phone the sidebar button first, then the thread's name (the
// project's name for its project thread), a quiet word for what the thread is (project thread,
// managed by the project thread, scratch), its status as mark and word from the one thread-state
// function, then the thread page's own controls (the diff toggle), then the shell's actions: Refresh
// on the project thread, the open thread's menu (Rename thread; U-10), and the scratch thread's
// button. Refresh and Scratch say their word beside their glyph while the header itself has the
// room (a 48rem container: a 1,440 px window with the work panel closed), and every action has a
// tooltip on a desktop (U-15). An earlier project thread (ADR 0048) reads "earlier project thread"
// and offers neither Refresh nor the menu. It keeps the `data-chat-header` hook the judges read.
//
// The band is drawn by its caller around three parts: the lead and the actions here (the shell's
// Messages) and the page's controls between them, which keep their own Messages.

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

/** What the header says about the open page. */
export interface HeaderContent {
  readonly title: string;
  /** The quiet word after the title: "project thread", "managed by cairn's project thread". */
  readonly role: Option.Option<string>;
  readonly status: Option.Option<RowStatus>;
  /** The open thread is its project's project thread, so Refresh is offered. */
  readonly canRefresh: boolean;
  /** The open thread's menu, for a thread the shell holds: its id and whether it is open. */
  readonly menu: Option.Option<{
    readonly threadId: ThreadId;
    readonly isOpen: boolean;
  }>;
  /** The scratch shortcut's hint: Cmd on an Apple platform, Ctrl elsewhere. */
  readonly scratchHint: string;
}

/** The header band around its parts. */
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

/** The header's lead: the phone's sidebar button, the title, the role and the status. */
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
          // The mark and its word share the status's tone, as a sidebar row's do.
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

/**
 * A header action that names itself (U-15): its glyph, and while the header band is 48rem wide or
 * more its word beside it; narrower, a square like an icon button. Its accessible name starts
 * with that word, and its tooltip says the whole name to a desktop pointer and keyboard focus.
 */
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

/** The header's actions: Refresh on the project thread, the thread's menu, and the scratch button. */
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
