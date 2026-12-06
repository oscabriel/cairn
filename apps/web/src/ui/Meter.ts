// The progress bar and meter. Progress is work moving toward done: a share of it, or
// indeterminate while the share is unknown. A meter is a reading against a limit (spend against a
// budget, a plan window's use): its bar takes the waiting tone past its warning threshold and the
// failed tone at the limit, and an unknown reading is drawn as unknown, never as zero (surfaces
// note, Meter; models note: "unknown never zero"). Both always show their reading in words beside
// the bar, which is the text alternative too (`aria-valuetext`).

import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { TYPE, WEIGHT_MEDIUM } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import type { Tone } from "./Tone.ts";
import { TONE_FILL, TONE_TEXT } from "./Tone.ts";

const TRACK =
  "relative h-1.5 w-full min-w-0 overflow-hidden rounded-(--radius-round) bg-select-3";

const BAR =
  "absolute inset-y-0 start-0 rounded-(--radius-round) transition-[width] duration-(--duration-move) ease-(--ease-motion)";

/** A share in 0 to 1 as a whole percent, clamped. */
const percentOf = (share: number): number =>
  Math.round(Math.min(1, Math.max(0, share)) * 100);

const labelLine = <Msg>(
  h: Html.H<Msg>,
  label: string,
  reading: string,
  readingClass: string
) =>
  h.div
    .class(
      "flex min-w-0 flex-wrap items-baseline justify-between gap-x-(--space-2)",
      TYPE.small
    )
    .children(
      h.span.class("min-w-0 text-ink-2", WEIGHT_MEDIUM).children(label),
      h.span
        .attr("data-reading", "")
        .class("tabular-nums", readingClass)
        .children(reading)
    );

/** A progress bar: a share in 0 to 1, or none while it is unknown (indeterminate). */
export const progress = <Msg>(
  h: Html.H<Msg>,
  label: string,
  share: Option.Option<number>,
  attributes?: Html.Attributes
) => {
  const reading = Option.match(share, {
    onNone: () => "Working",
    onSome: (value) => `${String(percentOf(value))}%`,
  });

  const base = h.div
    .attr("data-slot", "progress")
    .class("flex min-w-0 flex-col gap-(--space-1)");

  return (attributes === undefined ? base : base.attrs(attributes)).children(
    labelLine(h, label, reading, "text-ink-2"),
    h.div
      .attrs({
        role: "progressbar",
        "aria-label": label,
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-busy": Option.isNone(share) ? "true" : undefined,
        "aria-valuenow": Option.isSome(share)
          ? String(percentOf(share.value))
          : undefined,
        "aria-valuetext": reading,
      })
      .class(TRACK)
      .children(
        Option.match(share, {
          onNone: () =>
            h.div
              .attr("data-indeterminate", "")
              .class(
                BAR,
                TONE_FILL.working,
                "w-full opacity-60 motion-safe:animate-pulse"
              ),
          onSome: (value) =>
            h.div
              .class(BAR, TONE_FILL.working)
              .style({ width: `${String(percentOf(value))}%` }),
        })
      )
  );
};

/** A meter's reading: a value against a limit, the share where it warns, and its words. */
export interface MeterReading {
  /** None when the reading is unknown (a provider that reports no usage). */
  readonly value: Option.Option<number>;
  readonly max: number;
  /** The share of `max` from which the meter warns (the waiting tone), in 0 to 1. */
  readonly warnAt: number;
  /** The reading in words: `$1.20 of $5.00`. Used when the value is known. */
  readonly text: string;
}

/** The tone a reading draws in: failed at the limit, waiting past the warning share, else accent. */
export const meterTone = (reading: MeterReading): Option.Option<Tone> =>
  Option.map(reading.value, (value): Tone => {
    const share = reading.max <= 0 ? 1 : value / reading.max;

    if (share >= 1) {
      return "failed";
    }

    return share >= reading.warnAt ? "waiting" : "accent";
  });

/** The words an unknown reading shows: never zero. */
export const UNKNOWN_READING = "Unknown";

/** A meter: label and reading in words, and the bar in its threshold's tone. */
export const meter = <Msg>(
  h: Html.H<Msg>,
  label: string,
  reading: MeterReading,
  attributes?: Html.Attributes
) => {
  const tone = meterTone(reading);

  const text = Option.match(reading.value, {
    onNone: () => UNKNOWN_READING,
    onSome: () => reading.text,
  });

  const base = h.div
    .attr("data-slot", "meter")
    .attr(
      "data-tone",
      Option.getOrElse(tone, () => "unknown")
    )
    .class("flex min-w-0 flex-col gap-(--space-1)");

  return (attributes === undefined ? base : base.attrs(attributes)).children(
    labelLine(
      h,
      label,
      text,
      Option.match(tone, {
        onNone: () => "text-ink-3 italic",
        onSome: (known) =>
          known === "accent" ? "text-ink-1" : TONE_TEXT[known],
      })
    ),
    h.div
      .attrs({
        role: "meter",
        "aria-label": label,
        "aria-valuemin": "0",
        "aria-valuemax": String(reading.max),
        "aria-valuenow": Option.isSome(reading.value)
          ? String(Math.min(reading.value.value, reading.max))
          : undefined,
        "aria-valuetext": text,
      })
      .class(
        classNames(
          TRACK,
          Option.isNone(reading.value) &&
            "bg-[repeating-linear-gradient(135deg,var(--select-3)_0_4px,transparent_4px_8px)]"
        )
      )
      .children(
        Option.match(
          Option.zipWith(
            reading.value,
            tone,
            (value, known) => [value, known] as const
          ),
          {
            onNone: () => null,
            onSome: ([value, known]) =>
              h.div.class(BAR, TONE_FILL[known]).style({
                width: `${String(percentOf(reading.max <= 0 ? 1 : value / reading.max))}%`,
              }),
          }
        )
      )
  );
};
