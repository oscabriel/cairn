import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";

import type { Child } from "./Child.ts";
import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";

export interface RowConfig<Msg> {
  readonly onClick: Option.Option<Msg>;
  readonly isCurrent: boolean;
  readonly isEmphasised: boolean;
  readonly isDisabled: boolean;
  readonly attributes?: Html.Attributes | undefined;
}

export const rowDefaults = <Msg>(): RowConfig<Msg> => ({
  onClick: Option.none(),
  isCurrent: false,
  isEmphasised: false,
  isDisabled: false,
});

export interface RowContent<Msg = never, R = never> {
  readonly leading: Option.Option<Child<Msg, R>>;
  readonly title: string;
  readonly meta: Option.Option<string>;
  readonly hint: Option.Option<Child<Msg, R>>;
  readonly trailing: ReadonlyArray<Child<Msg, R>>;
}

const ROW =
  "group/row relative flex w-full min-w-0 items-center gap-(--space-1) rounded-(--radius-small) pe-(--space-1) text-ink-1 hover:bg-select-1 has-[[data-hover]]:bg-select-1 has-[[aria-current=true]]:bg-select-3 has-[[aria-current=true]]:hover:bg-select-4 has-[[data-slot=row-main][aria-disabled=true]]:hover:bg-transparent";

const MAIN = classNames(
  "flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start",
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION,
  DISABLED
);

export const row = <Msg, R = never>(
  h: Html.H<Msg>,
  config: RowConfig<Msg>,
  content: RowContent<Msg, R>
) => {
  const mainBase = Button(h, {
    props: {
      disabled: config.isDisabled,
      focusableWhenDisabled: true,
      type: "button",
    },
    onPress: Option.getOrUndefined(config.onClick),
  })
    .attr("data-slot", "row-main")
    .attr("aria-current", config.isCurrent ? "true" : undefined);

  const main = (
    config.attributes === undefined
      ? mainBase
      : mainBase.attrs(config.attributes)
  )
    .class(MAIN)
    .children(
      Option.getOrUndefined(content.leading),
      h.span
        .class(
          "min-w-0 flex-1 truncate",
          TYPE.ui,
          config.isEmphasised ? WEIGHT_STRONG : WEIGHT_MEDIUM
        )
        .children(content.title),
      Option.isSome(content.meta) &&
        h.span
          .class("shrink-0 tabular-nums text-ink-3", TYPE.small)
          .children(content.meta.value),
      Option.isSome(content.hint) &&
        h.span
          .attr("data-slot", "row-hint")
          .class("shrink-0 pointer-coarse:hidden")
          .children(content.hint.value)
    );

  return h.div
    .attr("data-slot", "row")
    .class(ROW)
    .children(main, ...content.trailing);
};
