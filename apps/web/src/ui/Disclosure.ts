import { Function, Option } from "effect";
import type { Html } from "effect/ui/html";
import { Collapsible } from "effect/ui/kit";

import type { Child } from "./Child.ts";
import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import { glyph } from "./Glyph.ts";
import { ChevronRight } from "./Phosphor.ts";

export interface DisclosureConfig<Msg> {
  readonly id: string;
  readonly isOpen: boolean;
  readonly onToggle: (isOpen: boolean) => Msg;
  readonly isDisabled: boolean;
  readonly attributes?: Html.Attributes | undefined;
}

export interface DisclosureContent<Msg = never, R = never> {
  readonly glyph: Option.Option<Child<Msg, R>>;
  readonly title: string;
  readonly tally: Option.Option<Child<Msg, R>>;
  readonly body: ReadonlyArray<Child<Msg, R>>;
}

const HEADER = classNames(
  "group/disclosure flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start text-ink-2 not-aria-disabled:hover:bg-select-1 not-aria-disabled:hover:text-ink-1 data-hover:bg-select-1 data-hover:text-ink-1 aria-expanded:text-ink-1",
  TYPE.ui,
  WEIGHT_MEDIUM,
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION,
  DISABLED
);

const CHEVRON =
  "inline-flex shrink-0 text-ink-3 motion-safe:transition-transform motion-safe:duration-(--duration-feedback) group-aria-expanded/disclosure:rotate-90";

export const disclosure = <Msg, R = never>(
  h: Html.H<Msg>,
  config: DisclosureConfig<Msg>,
  content: DisclosureContent<Msg, R>
) =>
  Collapsible(h, {
    key: config.id,
    props: {
      open: config.isOpen,
      disabled: config.isDisabled,
    },
    onEmit: {
      Toggled: ({ open }) => config.onToggle(open),
      Settled: Function.constUndefined,
    },
    view: (parts) => {
      const headerBase = parts
        .trigger(h.button)
        .attr("data-slot", "disclosure-header")
        .attr("aria-disabled", config.isDisabled ? "true" : undefined);

      const header = (
        config.attributes === undefined
          ? headerBase
          : headerBase.attrs(config.attributes)
      )
        .class(HEADER)
        .children(
          h.span
            .class(CHEVRON)
            .children(glyph(h, ChevronRight, "chevron-right", "regular")),
          Option.getOrUndefined(content.glyph),
          h.span.class("min-w-0 flex-1 truncate").children(content.title),
          Option.isSome(content.tally) &&
            h.span
              .attr("data-slot", "disclosure-tally")
              .class("ms-auto shrink-0")
              .children(content.tally.value)
        );

      const panel = parts
        .panel(h.div)
        ?.attr("data-slot", "disclosure-body")
        .class("min-w-0 ps-(--space-8) pe-(--space-2)")
        .children(...content.body);

      return parts
        .root(h.div)
        .attr("data-slot", "disclosure")
        .class("flex min-w-0 flex-col")
        .children(header, panel);
    },
  });
