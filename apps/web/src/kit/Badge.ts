import type { Html } from "effect/ui/html";

import { classNames, TYPE, WEIGHT_MEDIUM } from "./Classes.ts";
import { StatusGlyph } from "./Icons.ts";
import type { StatusMark } from "./Icons.ts";
import type { Tone } from "./Tone.ts";
import { TONE_FILL, TONE_TEXT, TONE_WASH } from "./Tone.ts";

export interface Status {
  readonly tone: Tone;
  readonly mark: StatusMark;
  readonly word: string;
}

export const statusBadgeClass = (tone: Tone): string =>
  classNames(
    "inline-flex h-[22px] shrink-0 items-center gap-(--space-1-5) whitespace-nowrap rounded-(--radius-round) px-(--space-2)",
    TYPE.small,
    WEIGHT_MEDIUM,
    TONE_WASH[tone],
    TONE_TEXT[tone]
  );

export const StatusBadge = <Msg>(h: Html.H<Msg>, status: Status) =>
  h.span
    .attrs({ "data-slot": "status-badge", "data-tone": status.tone })
    .class(statusBadgeClass(status.tone))
    .children(
      status.mark === "needs"
        ? h.span
            .attr("aria-hidden", "true")
            .class(
              "inline-block size-[7px] shrink-0 rounded-(--radius-round) bg-tone-waiting cairn-pulse-dot"
            )
        : StatusGlyph(h, status.mark, "small"),
      h.span(status.word)
    );

export const COUNT_BADGE_LIMIT = 99;

export const countLabel = (count: number): string =>
  count > COUNT_BADGE_LIMIT ? `${String(COUNT_BADGE_LIMIT)}+` : String(count);

export const CountBadge = <Msg>(h: Html.H<Msg>, tone: Tone, count: number) =>
  h.span
    .attrs({ "data-slot": "count-badge", "data-tone": tone })
    .class(
      "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-(--radius-round) px-1 tabular-nums text-surface-frame font-semibold",
      TYPE.micro,
      TONE_FILL[tone]
    )
    .children(countLabel(count));

export const Dot = <Msg>(h: Html.H<Msg>, tone: Tone, label: string) =>
  h.span
    .attrs({
      "data-slot": "dot",
      "data-tone": tone,
      role: "img",
      "aria-label": label,
    })
    .class(
      "inline-block size-2 shrink-0 rounded-(--radius-round)",
      TONE_FILL[tone],
      tone === "waiting" && "cairn-pulse-dot"
    );
