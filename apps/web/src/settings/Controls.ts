// The settings page's controls (plan look track L7): a native select as wide as its longest
// choice (never the row's full width) and a switch in the Stone look, each `--hit-target` tall on
// a coarse pointer with the focus ring on keyboard focus only and no resting shadow. Both keep
// their wiring (the label's `for`; the switch's `role="switch"` and `aria-checked` from
// `effect/ui/kit`'s `Switch`) and the ids the judges find them by.

import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";

const SELECT_CLASS = classNames(
  "h-8 w-auto min-w-28 max-w-full cursor-pointer rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-(--space-2) text-ink-1",
  TYPE.ui,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION,
  DISABLED
);

/** One choice: what is sent and what is shown. */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/** A select's state and wiring; its label is for assistive technology, the row says it aloud. */
export interface SelectConfig<Msg> {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<SelectOption>;
  readonly isDisabled: boolean;
  readonly onChange: (value: string) => Msg;
}

/** A labelled native select, controlled by `value`. */
export const select = <Msg>(h: Html.H<Msg>, config: SelectConfig<Msg>) =>
  h.div.class("flex min-w-0 max-w-full").children(
    h.label.attr("for", config.id).class("sr-only").children(config.label),
    h.select
      .id(config.id)
      .attr("data-slot", "select-trigger")
      .class(SELECT_CLASS)
      .disabled(config.isDisabled)
      .value(config.value)
      .on("change", ({ value }) => config.onChange(value))
      .children(
        config.options.map((option) =>
          h.option
            .key(option.value)
            .attr("value", option.value)
            .selected(option.value === config.value)
            .children(option.label)
        )
      )
  );

/** A switch's state and wiring. */
export interface SwitchConfig<Msg> {
  readonly id: string;
  readonly label: string;
  /** Whether the label shows beside the switch, or is for assistive technology only. */
  readonly showLabel: boolean;
  readonly isChecked: boolean;
  readonly isDisabled: boolean;
  readonly onToggle: (isChecked: boolean) => Msg;
}

const SWITCH_CLASS = classNames(
  "group/switch relative inline-flex h-8 w-11 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-round)",
  HIT_TARGET,
  FOCUS_RING,
  DISABLED
);

const TRACK_CLASS =
  "flex h-5 w-9 items-center rounded-(--radius-round) border border-stroke-2 bg-select-2 p-0.5 transition-[background-color] duration-(--duration-feedback) group-aria-checked/switch:border-transparent group-aria-checked/switch:bg-accent-fill";

const THUMB_CLASS =
  "block size-3.5 rounded-(--radius-round) bg-ink-2 transition-transform duration-(--duration-feedback) group-aria-checked/switch:translate-x-4 group-aria-checked/switch:bg-accent-ink";

/** A switch: the button is the size a finger hits, the track and thumb sit inside it. */
export const switchControl = <Msg>(h: Html.H<Msg>, config: SwitchConfig<Msg>) =>
  Switch(h, {
    props: { checked: config.isChecked, disabled: config.isDisabled },
    onToggle: ({ checked }) => config.onToggle(checked),
    view: (parts) =>
      h.div.class("flex items-center gap-(--space-2)").children(
        parts
          .root(h.button)
          .id(config.id)
          .attr("data-slot", "switch")
          .class(SWITCH_CLASS)
          .children(
            h.span
              .class(TRACK_CLASS)
              .children(
                parts
                  .thumb(h.span)
                  .attr("data-slot", "switch-thumb")
                  .class(THUMB_CLASS)
              )
          ),
        h.label
          .attr("for", config.id)
          .class(config.showLabel ? `text-ink-1 ${TYPE.ui}` : "sr-only")
          .children(config.label)
      ),
  });
