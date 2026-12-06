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

export const MENU_POPUP_CLASS =
  "flex max-w-[calc(100vw-2rem)] min-w-[min(12rem,calc(100vw-2rem))] flex-col rounded-(--radius-medium) border border-stroke-1 bg-surface-overlay p-(--space-1) text-ink-1 shadow-(--elevation-3) outline-none";

const MENU_ITEM_BASE = classNames(
  "flex min-h-8 w-full cursor-pointer select-none items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start hover:bg-select-2 data-active:bg-select-2 data-hover:bg-select-2 data-disabled:cursor-not-allowed data-disabled:opacity-50",
  TYPE.ui,
  HIT_HEIGHT,
  FOCUS_RING_INSET
);

const MENU_ITEM_INK = {
  plain: "text-ink-1 [&_svg]:text-ink-2",
  destructive: "text-tone-failed [&_svg]:text-current",
} as const;

export const menuItemClass = (isDestructive: boolean): string =>
  classNames(
    MENU_ITEM_BASE,
    isDestructive ? MENU_ITEM_INK.destructive : MENU_ITEM_INK.plain
  );

export const MENU_GROUP_LABEL_CLASS = classNames(
  "px-(--space-2) pt-(--space-2) pb-(--space-1) text-ink-3",
  TYPE.small,
  WEIGHT_MEDIUM
);

export const MENU_SEPARATOR_CLASS =
  "mx-(--space-2) my-(--space-1) h-px bg-stroke-1";

export const menuClassNames = {
  itemsClassName: MENU_POPUP_CLASS,
  groupClassName: "flex flex-col",
  separatorClassName: MENU_SEPARATOR_CLASS,
} as const;

export interface MenuItemLook<Msg = never, R = never> {
  readonly glyph: Option.Option<Child<Msg, R>>;
  readonly label: string;
  readonly hint: Option.Option<Child<Msg, R>>;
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

export interface PanelItem<Msg, R = never> {
  readonly look: MenuItemLook<Msg, R>;
  readonly isActive: boolean;
  readonly isDisabled: boolean;
  readonly onClick: Option.Option<Msg>;
}

export interface PanelGroup<Msg, R = never> {
  readonly heading: Option.Option<string>;
  readonly items: ReadonlyArray<PanelItem<Msg, R>>;
}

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
