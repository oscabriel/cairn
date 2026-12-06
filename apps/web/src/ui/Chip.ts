import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";

import type { Child } from "./Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import type { Tone } from "./Tone.ts";
import { TONE_TEXT, TONE_WASH } from "./Tone.ts";

const BASE = classNames(
  "inline-flex max-w-full min-w-0 shrink-0 items-center gap-(--space-1) rounded-(--radius-small) px-(--space-2) py-(--space-0-5)",
  TYPE.small,
  WEIGHT_MEDIUM
);

const TOGGLE = classNames(
  "cursor-pointer border border-stroke-2 text-ink-2 not-aria-pressed:hover:bg-select-1 data-hover:bg-select-1 aria-pressed:border-stroke-focus aria-pressed:bg-accent-wash aria-pressed:text-ink-1",
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

export const chipClass = (tone: Tone): string =>
  classNames(BASE, TONE_WASH[tone], TONE_TEXT[tone]);

export interface ChipContent<Msg = never, R = never> {
  readonly glyph: Option.Option<Child<Msg, R>>;
  readonly label: string;
  readonly count: Option.Option<number>;
}

const contentOf = <Msg, R = never>(
  h: Html.H<Msg>,
  content: ChipContent<Msg, R>
): ReadonlyArray<Child<Msg, R>> => [
  Option.getOrUndefined(content.glyph),
  h.span.class("min-w-0 truncate").children(content.label),
  Option.isSome(content.count) &&
    h.span
      .attr("data-chip-count", "")
      .class("tabular-nums text-ink-3")
      .children(String(content.count.value)),
];

export const chip = <Msg, R = never>(
  h: Html.H<Msg>,
  tone: Tone,
  content: ChipContent<Msg, R>,
  attributes?: Html.Attributes
) => {
  const base = h.span.attr("data-slot", "chip").attr("data-tone", tone);

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(chipClass(tone))
    .children(...contentOf(h, content));
};

export interface ToggleChipConfig<Msg> {
  readonly isPressed: boolean;
  readonly onClick: Option.Option<Msg>;
  readonly attributes?: Html.Attributes | undefined;
}

export const toggleChip = <Msg, R = never>(
  h: Html.H<Msg>,
  config: ToggleChipConfig<Msg>,
  content: ChipContent<Msg, R>
) => {
  const base = Button(h, {
    props: { type: "button" },
    onPress: Option.getOrUndefined(config.onClick),
  })
    .attr("data-slot", "chip")
    .attr("aria-pressed", config.isPressed ? "true" : "false");

  return (
    config.attributes === undefined ? base : base.attrs(config.attributes)
  )
    .class(BASE, TOGGLE)
    .children(...contentOf(h, content));
};
