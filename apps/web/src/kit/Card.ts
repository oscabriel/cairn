import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, TYPE, WEIGHT_STRONG } from "./Classes.ts";
import type { Tone } from "./Tone.ts";

export interface CardContent<
  Msg,
  Aside extends View.Children<Msg>,
  Body extends View.Children<Msg>,
  Actions extends View.Children<Msg>,
> {
  readonly tone: Tone;
  readonly rule: boolean;
  readonly title: string;
  readonly aside: Aside;
  readonly body: Body;
  readonly actions: Actions;
}

const cardSurfaceClass = (tone: Tone, rule: boolean): string => {
  if (tone === "waiting") {
    return "bg-(--approval-bg) shadow-[inset_0_0_0_1px_var(--approval-ring)]";
  }

  if (tone === "failed") {
    return "bg-tone-failed-wash";
  }

  if (rule) {
    return "bg-surface-raised shadow-[inset_0_0_0_1px_var(--stroke-1)]";
  }

  return "bg-select-1";
};

export const cardClass = (tone: Tone, rule: boolean): string =>
  classNames(
    "flex w-full min-w-0 flex-col gap-(--space-3) rounded-(--radius-large) p-(--space-4) text-ink-1",
    cardSurfaceClass(tone, rule)
  );

export const Card = <
  Msg,
  Aside extends View.Children<Msg>,
  Body extends View.Children<Msg>,
  Actions extends View.Children<Msg>,
>(
  h: Html.H<Msg>,
  content: CardContent<Msg, Aside, Body, Actions>
) =>
  h.section
    .attrs({ "data-slot": "card", "data-tone": content.tone })
    .class(cardClass(content.tone, content.rule))
    .children(
      h.header
        .class("flex min-w-0 flex-wrap items-center gap-(--space-2)")
        .children(
          h.h3
            .class("min-w-0 flex-1 break-words", TYPE.body, WEIGHT_STRONG)
            .children(content.title),
          content.aside
        ),
      h.div
        .class("min-w-0 break-words text-ink-2", TYPE.body)
        .children(content.body),
      h.footer
        .class(
          "flex flex-wrap items-center justify-end gap-(--space-2) empty:hidden"
        )
        .children(content.actions)
    );

export const RecordLines = <Msg>(
  h: Html.H<Msg>,
  lines: ReadonlyArray<readonly [string, string]>
) =>
  h.dl
    .class(
      "grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-(--space-4) gap-y-(--space-1-5)",
      TYPE.small
    )
    .children(
      lines.flatMap(([label, value]) => [
        h.dt.class("text-ink-3").children(label),
        h.dd.class("min-w-0 break-words text-ink-1").children(value),
      ])
    );
