// The row (the surfaces note's ActionRow): one line in a list, a thread or a subagent or a
// file, with a leading glyph, a title that truncates, quiet meta, a key hint, and trailing actions.
// The row's main area is one button, so a click anywhere on it opens the row; trailing actions are
// siblings of that button, never inside it. On a coarse pointer the row is at least `--hit-target`
// tall and the key hint is hidden (there is no keyboard to press it on).
//
// States: rest, hover, current (the open one, `aria-current`), emphasised (unseen work, a stronger
// title), and disabled.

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

/** A row's state and click. */
export interface RowConfig<Msg> {
  /** What a click on the row's main area sends. */
  readonly onClick: Option.Option<Msg>;
  /** The open one in its list (`aria-current`). */
  readonly isCurrent: boolean;
  /** Has something the user has not seen: a stronger title. */
  readonly isEmphasised: boolean;
  readonly isDisabled: boolean;
  /** More attributes on the row: test ids, hooks, `data-hover` and `data-focus`. */
  readonly attributes?: Html.Attributes | undefined;
}

/** A plain row: not current, no click. Spread over it to configure one. */
export const rowDefaults = <Msg>(): RowConfig<Msg> => ({
  onClick: Option.none(),
  isCurrent: false,
  isEmphasised: false,
  isDisabled: false,
});

/** What a row shows. */
export interface RowContent<Msg = never, R = never> {
  /** A status mark or avatar before the title. */
  readonly leading: Option.Option<Child<Msg, R>>;
  readonly title: string;
  /** Quiet words after the title: a time, a count, a project. */
  readonly meta: Option.Option<string>;
  /** A key hint, hidden on a coarse pointer. */
  readonly hint: Option.Option<Child<Msg, R>>;
  /** Actions after the row's main area, each its own button. */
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

/** A list row: its main area is one button; trailing actions sit beside it. */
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
