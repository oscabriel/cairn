import type { Html } from "effect/ui/html";

import type { Child } from "./Child.ts";
import { TYPE, WEIGHT_STRONG } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import type { Tone } from "./Tone.ts";
import { TONE_RULE } from "./Tone.ts";

export interface CardContent<Msg = never, R = never> {
  readonly tone: Tone;
  readonly rule?: boolean | undefined;
  readonly title: string;
  readonly aside: ReadonlyArray<Child<Msg, R>>;
  readonly body: ReadonlyArray<Child<Msg, R>>;
  readonly actions: ReadonlyArray<Child<Msg, R>>;
}

export const cardClass = (tone: Tone, rule = true): string =>
  classNames(
    "flex w-full min-w-0 flex-col gap-(--space-3) rounded-(--radius-medium) border border-stroke-1 bg-surface-raised p-(--space-4) text-ink-1 shadow-(--elevation-1)",
    rule ? `border-l-3 ${TONE_RULE[tone]}` : ""
  );

export const card = <Msg, R = never>(
  h: Html.H<Msg>,
  content: CardContent<Msg, R>,
  attributes?: Html.Attributes
) => {
  const base = h.section
    .attr("data-slot", "card")
    .attr("data-tone", content.tone);

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(cardClass(content.tone, content.rule ?? true))
    .children(
      h.header
        .class("flex min-w-0 flex-wrap items-center gap-(--space-2)")
        .children(
          h.h3
            .class("min-w-0 flex-1 break-words", TYPE.body, WEIGHT_STRONG)
            .children(content.title),
          ...content.aside
        ),
      h.div
        .class("min-w-0 break-words text-ink-2", TYPE.body)
        .children(...content.body),
      content.actions.length > 0 &&
        h.footer
          .class("flex flex-wrap items-center justify-end gap-(--space-2)")
          .children(...content.actions)
    );
};

export const recordLines = <Msg>(
  h: Html.H<Msg>,
  lines: ReadonlyArray<readonly [string, string]>
) =>
  h.dl
    .class(
      "grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-(--space-3) gap-y-(--space-1)",
      TYPE.ui
    )
    .children(
      ...lines.flatMap(([label, value]) => [
        h.dt.class("text-ink-3").children(label),
        h.dd.class("min-w-0 break-words text-ink-1").children(value),
      ])
    );

export const cardText = <Msg>(h: Html.H<Msg>, text: string) => h.p(text);
