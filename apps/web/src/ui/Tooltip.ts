import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { TYPE } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";

export const TOOLTIP_CLASS = classNames(
  "max-w-[min(20rem,calc(100vw-2rem))] w-max rounded-(--radius-small) border border-stroke-1 bg-surface-overlay px-(--space-2) py-(--space-1) text-ink-1 shadow-(--elevation-2) wrap-break-word",
  TYPE.small
);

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
