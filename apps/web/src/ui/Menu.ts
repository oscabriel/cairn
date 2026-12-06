// The menu: the look of a menu's popup, items, group headings and separators on the design tokens,
// and `menuPanel`, the same popup drawn open without the menu's behaviour, for the catalogue and
// for any surface that shows a menu's items in place. The active item carries `data-active` and a
// disabled one carries `aria-disabled` with `data-disabled`; the classes key on those, so both
// forms look alike. On a coarse pointer every item is a full touch target and key hints are hidden.

import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type { Child } from "./Child.ts";
import {
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";

/** The class string of the menu's popup. */
export const MENU_POPUP_CLASS =
  "flex max-w-[calc(100vw-2rem)] min-w-[min(12rem,calc(100vw-2rem))] flex-col rounded-(--radius-medium) border border-stroke-1 bg-surface-overlay p-(--space-1) text-ink-1 shadow-(--elevation-3) outline-none";

const MENU_ITEM_BASE = classNames(
  "flex min-h-8 w-full cursor-pointer select-none items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start hover:bg-select-2 data-active:bg-select-2 data-hover:bg-select-2 data-disabled:cursor-not-allowed data-disabled:opacity-50",
  TYPE.ui,
  HIT_HEIGHT,
  FOCUS_RING_INSET
);

/** An item's ink: its label and its glyph. A destructive item draws both in the failed tone. */
const MENU_ITEM_INK = {
  plain: "text-ink-1 [&_svg]:text-ink-2",
  destructive: "text-tone-failed [&_svg]:text-current",
} as const;

/** The class string of one item, destructive or not. */
export const menuItemClass = (isDestructive: boolean): string =>
  classNames(
    MENU_ITEM_BASE,
    isDestructive ? MENU_ITEM_INK.destructive : MENU_ITEM_INK.plain
  );

/** The class string of a group's heading. */
export const MENU_GROUP_LABEL_CLASS = classNames(
  "px-(--space-2) pt-(--space-2) pb-(--space-1) text-ink-3",
  TYPE.small,
  WEIGHT_MEDIUM
);

/** The class string of a separator between groups. */
export const MENU_SEPARATOR_CLASS =
  "mx-(--space-2) my-(--space-1) h-px bg-stroke-1";

/** The classes a menu view takes. */
export const menuClassNames = {
  itemsClassName: MENU_POPUP_CLASS,
  groupClassName: "flex flex-col",
  separatorClassName: MENU_SEPARATOR_CLASS,
} as const;

/** One item's look. */
export interface MenuItemLook<Msg = never, R = never> {
  readonly glyph: Option.Option<Child<Msg, R>>;
  readonly label: string;
  /** A key hint after the label, hidden on a coarse pointer. */
  readonly hint: Option.Option<Child<Msg, R>>;
  /** Ends or removes something: drawn in the failed tone. */
  readonly isDestructive: boolean;
}

const itemContent = <Msg, R = never>(
  h: Html.H<Msg>,
  look: MenuItemLook<Msg, R>
) =>
  h.span
    .attr("data-variant", look.isDestructive ? "destructive" : undefined)
    .class("flex min-w-0 flex-1 items-center gap-(--space-2)")
    .children(
      Option.getOrUndefined(look.glyph),
      h.span.class("min-w-0 flex-1 truncate").children(look.label),
      Option.isSome(look.hint) &&
        h.span
          .class("ms-auto shrink-0 pointer-coarse:hidden")
          .children(look.hint.value)
    );

/** An item in a drawn-open panel, with its state. */
export interface PanelItem<Msg, R = never> {
  readonly look: MenuItemLook<Msg, R>;
  /** The item the keyboard or pointer is on (`data-active`). */
  readonly isActive: boolean;
  readonly isDisabled: boolean;
  readonly onClick: Option.Option<Msg>;
}

/** A group of items in a drawn-open panel, with its heading if it has one. */
export interface PanelGroup<Msg, R = never> {
  readonly heading: Option.Option<string>;
  readonly items: ReadonlyArray<PanelItem<Msg, R>>;
}

/** One item of a drawn-open panel: a disabled item says so and takes no click. */
const panelItem = <Msg, R = never>(h: Html.H<Msg>, item: PanelItem<Msg, R>) => {
  let el = h.button
    .attrs({
      type: "button",
      role: "menuitem",
      "data-active": item.isActive ? "" : undefined,
      "data-variant": item.look.isDestructive ? "destructive" : undefined,
      "aria-disabled": item.isDisabled ? "true" : undefined,
      "data-disabled": item.isDisabled ? "" : undefined,
    })
    .class(menuItemClass(item.look.isDestructive));

  if (!item.isDisabled && Option.isSome(item.onClick)) {
    el = el.on("click", item.onClick.value);
  }

  return el.children(itemContent(h, item.look));
};

/**
 * The menu's popup drawn open, with no menu behaviour: groups with their headings, separated, and
 * each item in its state. The items are `menuitem` buttons, so they take focus and clicks.
 */
export const menuPanel = <Msg, R = never>(
  h: Html.H<Msg>,
  label: string,
  groups: ReadonlyArray<PanelGroup<Msg, R>>,
  attributes?: Html.Attributes
) => {
  const base = h.div.attrs({
    role: "menu",
    "aria-label": label,
    "data-slot": "menu",
  });

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(MENU_POPUP_CLASS)
    .children(
      ...groups.flatMap((group, index) => [
        index > 0 &&
          h.div.attr("role", "separator").class(MENU_SEPARATOR_CLASS),
        h.div
          .attr("role", "group")
          .class("flex flex-col")
          .children(
            Option.isSome(group.heading) &&
              h.div.class(MENU_GROUP_LABEL_CLASS).children(group.heading.value),
            ...group.items.map((item) => panelItem(h, item))
          ),
      ])
    );
};
