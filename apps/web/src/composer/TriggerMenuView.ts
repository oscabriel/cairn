// The composer's `/`, `@` and `$` menu (plan look track L7): classic's menu
// (`composer/TriggerMenu.ts`, which keeps its contents, keys and picking) drawn in the Stone look
// as a drawer above the box, in the page's flow (the box moves down to make room, so nothing hangs
// outside the lane). Each item is one row at least `--hit-target` tall on a coarse pointer;
// its name and description share the row, and each truncates with an ellipsis rather than
// spilling, so a narrow phone shows "/model  Switch response mo…" and never a sideways scroll.

import type { ComposerTriggerKind } from "@cairn/client-logic/ComposerTrigger";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { HIT_HEIGHT, TYPE } from "../ui/Classes.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { hovered } from "./Pointer.ts";
import { MENU_LIST_ID, menuContents, menuOptionId } from "./TriggerMenu.ts";
import type { MenuContents, MenuItem } from "./TriggerMenu.ts";

type H = Html.H<Message>;

const LISTBOX_LABEL: Readonly<Record<ComposerTriggerKind, string>> = {
  path: "Files and folders",
  "slash-command": "Commands",
  "slash-model": "Models",
  skill: "Skills",
};

const EMPTY_TEXT: Readonly<Record<ComposerTriggerKind, string>> = {
  path: "No matching files or folders.",
  skill: "No skills found. Try / to browse commands.",
  "slash-model": "No matching model.",
  "slash-command": "No matching command.",
};

const emptyText = (contents: MenuContents): string => {
  if (contents.loading) {
    return contents.trigger.kind === "path"
      ? "Searching workspace files..."
      : "Searching workspace skills...";
  }

  return Option.getOrElse(
    contents.error,
    () => EMPTY_TEXT[contents.trigger.kind]
  );
};

const ITEM_CLASS = `flex min-h-8 w-full min-w-0 cursor-pointer select-none items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) text-ink-1 hover:bg-select-1 data-active:bg-select-3 ${HIT_HEIGHT}`;

const itemRow = (item: MenuItem, isActive: boolean, h: H) =>
  h.div
    .key(item.id)
    .id(menuOptionId(item.id))
    .attrs({
      role: "option",
      "aria-selected": isActive ? "true" : "false",
      "data-slot": "command-item",
      "data-composer-item-id": item.id,
      "data-active": isActive ? "true" : undefined,
    })
    .class(ITEM_CLASS)
    .on("pointermove", hovered(Message.HighlightedMenuItem({ id: item.id })))
    .on("click", Message.PickedMenuItem({ id: item.id }))
    .children(
      h.span
        .class(
          `min-w-0 max-w-[45%] shrink-0 truncate font-(family-name:--font-code) ${TYPE.small}`
        )
        .children(item.label),
      h.span
        .class(`min-w-0 flex-1 truncate text-ink-2 ${TYPE.small}`)
        .children(item.description)
    );

/** The open menu's list, or what it says when nothing matches. */
const menuBody = (contents: MenuContents, h: H) =>
  contents.items.length > 0
    ? h.div
        .id(MENU_LIST_ID)
        .attrs({
          role: "listbox",
          "aria-label": LISTBOX_LABEL[contents.trigger.kind],
          "data-slot": "command-list",
        })
        .class(
          "max-h-72 min-h-0 overflow-y-auto overscroll-contain p-(--space-1-5)"
        )
        .children(
          h.div
            .attrs({ role: "group", "data-slot": "command-group" })
            .children(
              ...contents.items.map((item) =>
                itemRow(item, Option.contains(contents.activeId, item.id), h)
              )
            )
        )
    : h.p
        .class(`px-(--space-4) py-(--space-3) text-ink-2 ${TYPE.small}`)
        .children(emptyText(contents));

/** The drawer above the box while a `/`, `@` or `$` menu is open. */
export const triggerMenuView = (model: Model, h: H) =>
  Option.match(menuContents(model), {
    onNone: () => null,
    onSome: (contents) =>
      h.div
        .attr("data-composer-drawer-layer", "true")
        .class(
          "pointer-events-auto relative z-40 -mb-px flex flex-col px-(--space-3)"
        )
        .children(
          h.div
            .attrs({
              "data-composer-banner-surface": "floating",
              "data-composer-command-drawer": "true",
            })
            .class(
              "flex min-h-0 w-full flex-col overflow-hidden rounded-t-(--radius-medium) border border-b-0 border-stroke-2 bg-surface-overlay shadow-(--elevation-2)"
            )
            .children(
              h.div
                .attrs({
                  "data-testid": "composer-menu",
                  "data-trigger": contents.trigger.kind,
                })
                .class("flex min-h-0 flex-col")
                .children(menuBody(contents, h))
            )
        ),
  });
