import { Function, Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { ContextMenu, Menu as KitMenu } from "effect/ui/kit";
import type { ContextMenuParts } from "effect/ui/kit";

import { buttonClass } from "./Button.ts";
import type { ButtonSize, ButtonVariant } from "./Button.ts";
import { classNames, FOCUS_RING_INSET, HIT_HEIGHT, TYPE } from "./Classes.ts";
import { Icon } from "./Icons.ts";
import type { IconName } from "./Icons.ts";

export interface MenuAction {
  readonly value: string;
  readonly label: string;
  readonly icon: Option.Option<IconName>;
  readonly isDestructive: boolean;
  readonly isDisabled: boolean;
}

export const menuAction = (value: string, label: string): MenuAction => ({
  value,
  label,
  icon: Option.none(),
  isDestructive: false,
  isDisabled: false,
});

export interface MenuTriggerLook {
  readonly variant: ButtonVariant;
  readonly size: ButtonSize;
  readonly icon: IconName;
}

export interface ActionMenuConfig<Msg> {
  readonly key: string;
  readonly label: string;
  readonly open: boolean;
  readonly actions: ReadonlyArray<MenuAction>;
  readonly trigger: MenuTriggerLook;
  readonly onOpenChange: (open: boolean) => Msg;
  readonly onPick: (value: string) => Msg;
}

export const MENU_POSITIONER_CLASS =
  "m-0 overflow-visible border-0 bg-transparent p-0 z-(--layer-popover)";

export const MENU_POPUP_CLASS =
  "flex max-w-[calc(100vw-2rem)] min-w-[min(12rem,calc(100vw-2rem))] flex-col rounded-(--radius-medium) bg-surface-overlay p-(--space-1) text-ink-1 shadow-(--elevation-3) outline-none origin-(--transform-origin) transition-[opacity,transform] duration-(--duration-feedback) ease-(--ease-motion) data-starting-style:opacity-0 data-starting-style:scale-[0.96] data-ending-style:opacity-0 data-ending-style:scale-[0.96]";

const MENU_ITEM_BASE = classNames(
  "flex min-h-8 w-full cursor-pointer select-none items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start outline-none data-highlighted:bg-select-2 data-disabled:cursor-not-allowed data-disabled:opacity-50",
  TYPE.ui,
  HIT_HEIGHT,
  FOCUS_RING_INSET
);

export const menuItemClass = (isDestructive: boolean): string =>
  classNames(
    MENU_ITEM_BASE,
    isDestructive
      ? "text-tone-failed [&_svg]:text-current"
      : "text-ink-1 [&_svg]:text-ink-2"
  );

export interface DrawnTriggerMenuConfig<Msg> {
  readonly key: string;
  readonly label: string;
  readonly open: boolean;
  readonly actions: ReadonlyArray<MenuAction>;
  readonly triggerClass: string;
  readonly triggerContent: View.Content<Msg>;
  readonly onOpenChange: (open: boolean) => Msg;
  readonly onPick: (value: string) => Msg;
}

export const DrawnTriggerMenu = <Msg>(
  h: Html.H<Msg>,
  config: DrawnTriggerMenuConfig<Msg>
) =>
  KitMenu(h, {
    key: config.key,
    props: {
      open: config.open,
      items: config.actions.map((action) => ({
        value: action.value,
        label: action.label,
        disabled: action.isDisabled,
      })),
    },
    onEmit: {
      RequestedOpen: () => config.onOpenChange(true),
      RequestedClose: () => config.onOpenChange(false),
      Picked: ({ value }) => config.onPick(value),
      Highlighted: Function.constUndefined,
      RequestedQuery: Function.constUndefined,
      Settled: Function.constUndefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        menu
          .trigger({
            element: h.button
              .attrs({
                type: "button",
                "aria-label": config.label,
                title: config.label,
              })
              .class(config.triggerClass),
          })
          .children(config.triggerContent),
        menu
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            menu
              .popup(h.div)
              .attr("data-slot", "menu")
              .class(MENU_POPUP_CLASS)
              .children(menuItems(h, menu.item, config.actions))
          )
      ),
  });

export const ActionMenu = <Msg>(
  h: Html.H<Msg>,
  config: ActionMenuConfig<Msg>
) =>
  DrawnTriggerMenu(h, {
    key: config.key,
    label: config.label,
    open: config.open,
    actions: config.actions,
    triggerClass: classNames(
      buttonClass(config.trigger.variant, config.trigger.size),
      config.trigger.size === "small" ? "w-7 px-0" : "w-8 px-0"
    ),
    triggerContent: Icon(h, config.trigger.icon),
    onOpenChange: config.onOpenChange,
    onPick: config.onPick,
  });

type MenuItemPart = ContextMenuParts["item"];

const menuItems = <Msg>(
  h: Html.H<Msg>,
  item: MenuItemPart,
  actions: ReadonlyArray<MenuAction>
) =>
  actions.map((action) =>
    item({ element: h.div, value: action.value })
      .attr("data-variant", action.isDestructive ? "destructive" : undefined)
      .class(menuItemClass(action.isDestructive))
      .children(
        Option.match(action.icon, {
          onNone: () => null,
          onSome: (name) => Icon(h, name),
        }),
        h.span.class("min-w-0 flex-1 truncate").children(action.label)
      )
  );

export type MenuAreaTrigger = ContextMenuParts["trigger"];

export interface PlacedMenuConfig<Msg, R> {
  readonly key: string;
  readonly label: string;
  readonly open: boolean;
  readonly actions: ReadonlyArray<MenuAction>;
  readonly onOpen: (triggerId: Option.Option<string>) => Msg;
  readonly onClose: Msg;
  readonly onPick: (value: string) => Msg;
  readonly view: (trigger: MenuAreaTrigger) => View.Content<Msg, R>;
}

export const PlacedActionMenu = <Msg, R = never>(
  h: Html.H<Msg>,
  config: PlacedMenuConfig<Msg, R>
) =>
  ContextMenu(h, {
    key: config.key,
    props: {
      open: config.open,
      items: config.actions.map((action) => ({
        value: action.value,
        label: action.label,
        disabled: action.isDisabled,
      })),
    },
    onEmit: {
      RequestedOpen: ({ triggerId }) =>
        config.onOpen(Option.fromNullishOr(triggerId)),
      RequestedClose: () => config.onClose,
      Picked: ({ value }) => config.onPick(value),
      Highlighted: Function.constUndefined,
      Settled: Function.constUndefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        config.view(menu.trigger),
        menu
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            menu
              .popup(h.div)
              .attrs({ "data-slot": "menu", "aria-label": config.label })
              .class(MENU_POPUP_CLASS)
              .children(menuItems(h, menu.item, config.actions))
          )
      ),
  });
