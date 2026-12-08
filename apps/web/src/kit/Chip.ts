import { Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button as KitButton } from "effect/ui/kit";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import type { Tone } from "./Tone.ts";
import { TONE_TEXT, TONE_WASH } from "./Tone.ts";

const BASE = classNames(
  "inline-flex max-w-full min-w-0 shrink-0 items-center gap-(--space-1-5) rounded-(--radius-small) px-(--space-2) py-(--space-1)",
  TYPE.small,
  WEIGHT_MEDIUM
);

const TOGGLE = classNames(
  "cursor-pointer bg-select-1 text-ink-2 not-aria-pressed:hover:bg-select-2 not-aria-pressed:hover:text-ink-1 data-hover:bg-select-2 aria-pressed:bg-select-3 aria-pressed:text-ink-1",
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION,
  PRESS_FEEDBACK
);

export const chipClass = (tone: Tone): string =>
  classNames(BASE, TONE_WASH[tone], TONE_TEXT[tone]);

export interface ChipContent<Msg> {
  readonly glyph: Option.Option<View.Input<Msg>>;
  readonly label: string;
  readonly count: Option.Option<number>;
}

const contentOf = <Msg>(h: Html.H<Msg>, content: ChipContent<Msg>) => [
  Option.getOrUndefined(content.glyph),
  h.span.class("min-w-0 truncate").children(content.label),
  Option.isSome(content.count) &&
    h.span
      .attr("data-chip-count", "")
      .class("tabular-nums text-ink-3")
      .children(String(content.count.value)),
];

export const Chip = <Msg>(
  h: Html.H<Msg>,
  tone: Tone,
  content: ChipContent<Msg>
) =>
  h.span
    .attrs({ "data-slot": "chip", "data-tone": tone })
    .class(chipClass(tone))
    .children(...contentOf(h, content));

export interface ToggleChipConfig<Msg> {
  readonly isPressed: boolean;
  readonly onPress: Option.Option<Msg>;
}

export const ToggleChip = <Msg>(
  h: Html.H<Msg>,
  config: ToggleChipConfig<Msg>,
  content: ChipContent<Msg>
) =>
  KitButton(h, {
    props: { type: "button" },
    onPress: Option.getOrUndefined(config.onPress),
  })
    .attrs({
      "data-slot": "chip",
      "aria-pressed": config.isPressed ? "true" : "false",
    })
    .class(BASE, TOGGLE)
    .children(...contentOf(h, content));
