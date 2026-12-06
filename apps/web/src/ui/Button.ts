// The button: four variants on the design tokens, two sizes, and the states a control has
// (rest, hover, pressed for a toggle, keyboard focus, busy, disabled). Behaviour comes from
// `effect/ui/kit`'s `Button`: always `type="button"`, focusable when disabled (`aria-disabled`),
// and no click while disabled or busy. On a coarse pointer every size is at least `--hit-target`
// each way.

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

/**
 * A button's look: `primary` is the one action of a surface (the accent fill), `secondary` an
 * action beside it, `ghost` a quiet action in chrome, `danger` an action that ends or removes.
 */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

/** Every variant, in the order the catalogue shows them. */
export const BUTTON_VARIANTS: ReadonlyArray<ButtonVariant> = [
  "primary",
  "secondary",
  "ghost",
  "danger",
];

/** A button's size: `regular` for a surface's actions, `small` inside rows, cards and chips. */
export type ButtonSize = "regular" | "small";

// A busy button takes no click (it is `aria-disabled`) but is not faded: its mark says why.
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

/** The class string of a button with `variant` and `size`. */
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

/** A button's look and behaviour. */
export interface ButtonConfig<Msg, R = never> {
  readonly variant: ButtonVariant;
  readonly size: ButtonSize;
  /** What a click sends; none for a button that only shows. */
  readonly onClick: Option.Option<Msg>;
  readonly isDisabled: boolean;
  /** Working on its action: shows the busy mark before the label and takes no click. */
  readonly isBusy: boolean;
  /** A toggle's state (`aria-pressed`); none for a plain button. */
  readonly isPressed: Option.Option<boolean>;
  /** The accessible name when the label alone does not say what the button does. */
  readonly ariaLabel: Option.Option<string>;
  /** Optional pre-wired `<button>` builder (e.g. a kit Dialog's `parts.close(h.button)`). */
  readonly element?: ButtonElement<Msg, R> | undefined;
  /** More attributes: test ids, hooks, `data-hover` and `data-focus` in the catalogue. */
  readonly attributes?: Html.Attributes | undefined;
}

/** A regular secondary button with no click. Spread over it to configure one. */
export const buttonDefaults = <Msg, R = never>(): ButtonConfig<Msg, R> => ({
  variant: "secondary",
  size: "regular",
  onClick: Option.none(),
  isDisabled: false,
  isBusy: false,
  isPressed: Option.none(),
  ariaLabel: Option.none(),
});

/** Applies the common button attributes (slot, pressed, busy, aria-label, caller attributes). */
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

/** A button, always `type="button"`. */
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
