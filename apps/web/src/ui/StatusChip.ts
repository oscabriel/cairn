import type { StateLook } from "@cairn/client-logic/ThreadState";
import type { Html } from "effect/ui/html";

import { TYPE, WEIGHT_MEDIUM } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import type { StatusMark } from "./Glyph.ts";
import { statusGlyph } from "./Glyph.ts";
import type { Tone } from "./Tone.ts";
import { TONE_TEXT, TONE_WASH, toneOfThreadTone } from "./Tone.ts";

export interface Status {
  readonly tone: Tone;
  readonly mark: StatusMark;
  readonly word: string;
}

export const statusChipClass = (tone: Tone): string =>
  classNames(
    "inline-flex shrink-0 items-center gap-(--space-1) whitespace-nowrap rounded-(--radius-small) py-(--space-0-5) ps-(--space-1-5) pe-(--space-2)",
    TYPE.small,
    WEIGHT_MEDIUM,
    TONE_WASH[tone],
    TONE_TEXT[tone]
  );

export const statusChip = <Msg>(
  h: Html.H<Msg>,
  status: Status,
  attributes?: Html.Attributes
) => {
  const base = h.span
    .attr("data-slot", "status-chip")
    .attr("data-tone", status.tone);

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(statusChipClass(status.tone))
    .children(statusGlyph(h, status.mark, "small"), h.span(status.word));
};

export const statusOfLabel = (label: StateLook): Status => ({
  tone: toneOfThreadTone(label.tone),
  mark: label.mark,
  word: label.word,
});
