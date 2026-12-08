import { Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button as KitButton } from "effect/ui/kit";
import type { ButtonElement } from "effect/ui/kit";

import {
  classNames,
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { StatusGlyph } from "./Icons.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export type ButtonSize = "regular" | "small";

const BASE =
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-(--radius-small) border aria-busy:cursor-progress aria-busy:opacity-100!";

const VARIANT: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "border-transparent bg-accent-fill text-accent-ink not-aria-disabled:hover:bg-accent-fill/90 data-hover:bg-accent-fill/90",
  secondary:
    "border-stroke-2 bg-select-1 text-ink-1 not-aria-disabled:hover:bg-select-2 data-hover:bg-select-2 aria-pressed:bg-select-3 aria-pressed:border-stroke-focus",
  ghost:
    "border-transparent text-ink-2 not-aria-disabled:hover:bg-select-1 not-aria-disabled:hover:text-ink-1 data-hover:bg-select-1 data-hover:text-ink-1 aria-pressed:bg-select-3 aria-pressed:text-ink-1",
  danger:
    "border-stroke-2 bg-tone-failed-wash text-tone-failed not-aria-disabled:hover:border-tone-failed data-hover:border-tone-failed",
};

const SIZE: Readonly<Record<ButtonSize, string>> = {
  regular: classNames(
    "h-9 gap-(--space-2) px-(--space-3)",
    TYPE.ui,
    WEIGHT_MEDIUM
  ),
  small: classNames(
    "h-7 gap-(--space-1-5) px-(--space-2)",
    TYPE.small,
    WEIGHT_MEDIUM
  ),
};

const SQUARE: Readonly<Record<ButtonSize, string>> = {
  regular: "w-9 px-0",
  small: "w-7 px-0",
};

export const buttonClass = (variant: ButtonVariant, size: ButtonSize): string =>
  classNames(
    BASE,
    VARIANT[variant],
    SIZE[size],
    HIT_TARGET,
    FOCUS_RING,
    FEEDBACK_MOTION,
    DISABLED
  );

export interface ButtonConfig<Msg, R = never> {
  readonly variant: ButtonVariant;
  readonly size: ButtonSize;
  readonly onPress: Option.Option<Msg>;
  readonly isDisabled: boolean;
  readonly isBusy: boolean;
  readonly isPressed: Option.Option<boolean>;
  readonly label: Option.Option<string>;
  readonly element: Option.Option<ButtonElement<Msg, R>>;
}

export const buttonDefaults = <Msg, R = never>(): ButtonConfig<Msg, R> => ({
  variant: "secondary",
  size: "regular",
  onPress: Option.none(),
  isDisabled: false,
  isBusy: false,
  isPressed: Option.none(),
  label: Option.none(),
  element: Option.none(),
});

const kitButton = <Msg, R>(h: Html.H<Msg>, config: ButtonConfig<Msg, R>) => {
  const base = KitButton(h, {
    element: Option.getOrUndefined(config.element),
    props: {
      disabled: config.isDisabled || config.isBusy,
      focusableWhenDisabled: true,
      type: "button",
    },
    onPress: Option.getOrUndefined(config.onPress),
  }).attrs({
    "data-slot": "button",
    "aria-pressed": Option.getOrUndefined(
      Option.map(config.isPressed, (pressed) => (pressed ? "true" : "false"))
    ),
    "aria-busy": config.isBusy ? "true" : undefined,
    "aria-label": Option.getOrUndefined(config.label),
  });

  return base;
};

const busyGlyph = <Msg>(h: Html.H<Msg>, size: ButtonSize) =>
  StatusGlyph(h, "busy", size === "small" ? "small" : "regular");

export const Button = <Msg, R = never, C extends View.Children<Msg> = []>(
  h: Html.H<Msg>,
  config: ButtonConfig<Msg, R>,
  children: C
) =>
  kitButton(h, config)
    .class(buttonClass(config.variant, config.size))
    .children(config.isBusy && busyGlyph(h, config.size), children);

export const IconButton = <Msg, R = never>(
  h: Html.H<Msg>,
  config: ButtonConfig<Msg, R>,
  label: string,
  glyph: View.Input<Msg>
) =>
  kitButton(h, { ...config, label: Option.some(label) })
    .attr("title", label)
    .class(buttonClass(config.variant, config.size), SQUARE[config.size])
    .children(config.isBusy ? busyGlyph(h, config.size) : glyph);
