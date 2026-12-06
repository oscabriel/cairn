// The tooltip: a short line on the overlay surface that names what a pointer rests on. It
// repeats a name the control already has (an icon button's `aria-label`) and never holds the only
// copy of anything, since a phone has no hover. `tooltipBubble` draws the bubble alone, for the
// catalogue. `withTooltip` is the live views' form (U-15): the same bubble under a control, shown
// by CSS from `md` while the pointer rests on it or it has keyboard focus, so a header or a row
// needs no state per control.

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { TYPE } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";

/** The class string of the tooltip's bubble. */
export const TOOLTIP_CLASS = classNames(
  "max-w-[min(20rem,calc(100vw-2rem))] w-max rounded-(--radius-small) border border-stroke-1 bg-surface-overlay px-(--space-2) py-(--space-1) text-ink-1 shadow-(--elevation-2) wrap-break-word",
  TYPE.small
);

/** The bubble alone, with the tooltip role; `id` is what its trigger's `aria-describedby` names. */
export const tooltipBubble = <Msg>(
  h: Html.H<Msg>,
  id: string,
  text: string,
  attributes?: Html.Attributes
) => {
  const base = h.div
    .id(id)
    .attr("role", "tooltip")
    .attr("data-slot", "tooltip");

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(TOOLTIP_CLASS)
    .children(text);
};

/**
 * Where a hover tooltip sits: under its control or over it (for a control at the foot of the
 * screen), lined up with the control's start edge, its centre or its end edge, so it stays on
 * screen at either end.
 */
export type TooltipAlign =
  | "start"
  | "center"
  | "end"
  | "above-center"
  | "above-end";

const ALIGN: Readonly<Record<TooltipAlign, string>> = {
  start: "top-full mt-(--space-1) start-0",
  center: "top-full mt-(--space-1) start-1/2 -translate-x-1/2",
  end: "top-full mt-(--space-1) end-0",
  "above-center": "bottom-full mb-(--space-1) start-1/2 -translate-x-1/2",
  "above-end": "bottom-full mb-(--space-1) end-0",
};

/**
 * `control` with its tooltip under it (or over it, `align`): from `md`, the bubble shows while the
 * pointer rests on the control or the control has keyboard focus, and never on a phone or while
 * the menu the control opens is open. It repeats the control's own accessible name, so it is
 * hidden from assistive technology, which already hears the name.
 */
export const withTooltip = <Msg, R = never>(
  h: Html.H<Msg>,
  control: View.Input<Msg, R>,
  text: string,
  align: TooltipAlign = "center"
) =>
  h.span
    .attr("data-slot", "tooltip-anchor")
    .class("group/tooltip relative inline-flex shrink-0")
    .children(
      control,
      h.span
        .attr("data-slot", "tooltip")
        .attr("aria-hidden", "true")
        .class(
          TOOLTIP_CLASS,
          "pointer-events-none absolute z-(--layer-tooltip) hidden md:group-hover/tooltip:block md:group-has-[:focus-visible]/tooltip:block group-has-[[aria-expanded=true]]/tooltip:invisible",
          ALIGN[align]
        )
        .children(text)
    );
