import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ButtonElement } from "effect/ui/kit";

import type { Child } from "./Child.ts";
import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import { statusGlyph } from "./Glyph.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export const BUTTON_VARIANTS: ReadonlyArray<ButtonVariant> = [
  "primary",
  "secondary",
  "ghost",
  "danger",
];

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
  readonly onClick: Option.Option<Msg>;
  readonly isDisabled: boolean;
  readonly isBusy: boolean;
  readonly isPressed: Option.Option<boolean>;
  readonly ariaLabel: Option.Option<string>;
  readonly element?: ButtonElement<Msg, R> | undefined;
  readonly attributes?: Html.Attributes | undefined;
}

export const buttonDefaults = <Msg, R = never>(): ButtonConfig<Msg, R> => ({
  variant: "secondary",
  size: "regular",
  onClick: Option.none(),
  isDisabled: false,
  isBusy: false,
  isPressed: Option.none(),
  ariaLabel: Option.none(),
});

export const applyButtonAttrs = <Msg, R = never>(
  el: ButtonElement<Msg, R>,
  config: ButtonConfig<Msg, R>
): ButtonElement<Msg, R> => {
  let out = el.attr("data-slot", "button");

  if (Option.isSome(config.isPressed)) {
    out = out.attr("aria-pressed", config.isPressed.value ? "true" : "false");
  }

  if (config.isBusy) {
    out = out.attr("aria-busy", "true");
  }

  if (Option.isSome(config.ariaLabel)) {
    out = out.attr("aria-label", config.ariaLabel.value);
  }

  if (config.attributes !== undefined) {
    out = out.attrs(config.attributes);
  }

  return out;
};

export const button = <Msg, R = never>(
  h: Html.H<Msg>,
  config: ButtonConfig<Msg, R>,
  children: ReadonlyArray<Child<Msg, R>>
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
    config
  )
    .class(buttonClass(config.variant, config.size))
    .children(
      config.isBusy &&
        statusGlyph(h, "busy", config.size === "small" ? "small" : "regular"),
      ...children
    );
