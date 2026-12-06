// The icon button: a square button holding one glyph, in the button's variants and states.
// It has no visible words, so its accessible name is required; `iconButtonWithTooltip` pairs it
// with a tooltip (U-15), which repeats the name for a desktop pointer and keyboard focus and is
// never the only place it is said.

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

/** An icon button's look and behaviour: a button's, with the name it must have. */
export interface IconButtonConfig<Msg, R = never> extends Omit<
  ButtonConfig<Msg, R>,
  "ariaLabel"
> {
  /** The accessible name: what the button does, in words. */
  readonly label: string;
}

/** The class string of an icon button with `config`'s variant and size. */
export const iconButtonClass = <Msg, R = never>(
  config: IconButtonConfig<Msg, R>
): string =>
  classNames(buttonClass(config.variant, config.size), SQUARE[config.size]);

/** A square button with one glyph and an accessible name, always `type="button"`. */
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

/** An icon button with its name as a tooltip under it (`withTooltip`), lined up with `align`. */
export const iconButtonWithTooltip = <Msg, R = never>(
  h: Html.H<Msg>,
  config: IconButtonConfig<Msg, R>,
  glyphNode: Child<Msg, R>,
  align: TooltipAlign = "center"
) => withTooltip(h, iconButton(h, config, glyphNode), config.label, align);
