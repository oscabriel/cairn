import { Option, Predicate } from "effect";
import type { Html } from "effect/ui/html";

import { buttonDefaults } from "../ui/Button.ts";
import { glyph } from "../ui/Glyph.ts";
import { iconButtonWithTooltip } from "../ui/IconButton.ts";
import { menuPanel } from "../ui/Menu.ts";
import type { PanelItem } from "../ui/Menu.ts";
import { Ellipsis, Pencil, Trash2 } from "../ui/Phosphor.ts";
import { Message } from "./Message.ts";
import type { ManageAction, MenuTarget } from "./Model.ts";

export const menuAnchor = (
  h: Html.H<Message>,
  config: {
    readonly target: MenuTarget;
    readonly label: string;
    readonly testId: string;
    readonly isOpen: boolean;
    readonly items: ReadonlyArray<PanelItem<Message>>;
  }
) =>
  h.div.class("relative shrink-0").children(
    iconButtonWithTooltip(
      h,
      {
        ...buttonDefaults<Message>(),
        variant: "ghost",
        label: config.label,
        onClick: Option.some(Message.ClickedMenu({ target: config.target })),
        attributes: {
          "data-testid": config.testId,
          "aria-haspopup": "menu",
          "aria-expanded": config.isOpen ? "true" : "false",
        },
      },
      glyph(h, Ellipsis, "ellipsis", "regular"),
      "end"
    ),
    config.isOpen
      ? h.div
          .class("contents")
          .children(
            h.div
              .attr("aria-hidden", "true")
              .on("click", Message.ClickedCloseMenu())
              .class("fixed inset-0 z-(--layer-popover)"),
            h.div
              .class(
                "absolute end-0 top-full z-(--layer-popover) mt-(--space-1)"
              )
              .children(
                menuPanel(
                  h,
                  config.label,
                  [{ heading: Option.none(), items: config.items }],
                  { "data-testid": `${config.testId}-items` }
                )
              )
          )
      : null
  );

export const manageItem = (
  h: Html.H<Message>,
  label: string,
  action: ManageAction
): PanelItem<Message> => {
  const isRemove = Predicate.isTagged(action, "RemoveProject");

  return {
    look: {
      glyph: Option.some(
        isRemove
          ? glyph(h, Trash2, "trash-2", "small")
          : glyph(h, Pencil, "pencil", "small")
      ),
      label,
      hint: Option.none(),
      isDestructive: isRemove,
    },
    isActive: false,
    isDisabled: false,
    onClick: Option.some(Message.ClickedManage({ action })),
  };
};
