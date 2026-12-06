import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";

import type { ButtonConfig, ButtonSize } from "./Button.ts";
import { applyButtonAttrs, buttonClass } from "./Button.ts";
import type { Child } from "./Child.ts";
import { classNames } from "./ClassNames.ts";
import { statusGlyph } from "./Glyph.ts";
import type { TooltipAlign } from "./Tooltip.ts";
import { withTooltip } from "./Tooltip.ts";

const SQUARE: Readonly<Record<ButtonSize, string>> = {
  regular: "w-9 px-0",
  small: "w-7 px-0",
};

export interface IconButtonConfig<Msg, R = never> extends Omit<
  ButtonConfig<Msg, R>,
  "ariaLabel"
> {
  readonly label: string;
}

export const iconButtonClass = <Msg, R = never>(
  config: IconButtonConfig<Msg, R>
): string =>
  classNames(buttonClass(config.variant, config.size), SQUARE[config.size]);

export const iconButton = <Msg, R = never>(
  h: Html.H<Msg>,
  config: IconButtonConfig<Msg, R>,
  glyphNode: Child<Msg, R>
) =>
  applyButtonAttrs(
    Button(h, {
      element: config.element,
      props: {
        disabled: config.isDisabled || config.isBusy,
        focusableWhenDisabled: true,
        type: "button",
      },
      onPress: Option.getOrUndefined(config.onClick),
    }),
    { ...config, ariaLabel: Option.some(config.label) }
  )
    .class(iconButtonClass(config))
    .children(
      config.isBusy
        ? statusGlyph(h, "busy", config.size === "small" ? "small" : "regular")
        : glyphNode
    );

export const iconButtonWithTooltip = <Msg, R = never>(
  h: Html.H<Msg>,
  config: IconButtonConfig<Msg, R>,
  glyphNode: Child<Msg, R>,
  align: TooltipAlign = "center"
) => withTooltip(h, iconButton(h, config, glyphNode), config.label, align);
