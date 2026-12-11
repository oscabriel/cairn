import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { TYPE } from "../../kit/Classes.ts";
import type { ContextUsage } from "../../queries/TranscriptState.ts";

export type ContextTone = "calm" | "warning" | "critical";

export interface ContextReading {
  readonly percent: number;
  readonly label: string;
  readonly title: string;
  readonly tone: ContextTone;
}

export const CONTEXT_WARNING_PERCENT = 80;

export const CONTEXT_CRITICAL_PERCENT = 90;

const toneOf = (percent: number): ContextTone => {
  if (percent >= CONTEXT_CRITICAL_PERCENT) {
    return "critical";
  }

  return percent >= CONTEXT_WARNING_PERCENT ? "warning" : "calm";
};

const exactTokens = (tokens: number): string => tokens.toLocaleString("en-US");

const shortTokens = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${String(Math.round(tokens / 100_000) / 10)}M`;
  }

  return tokens >= 1000
    ? `${String(Math.round(tokens / 1000))}k`
    : String(tokens);
};

export const contextReadingOf = (
  usage: Option.Option<ContextUsage>
): Option.Option<ContextReading> =>
  Option.flatMap(usage, (known) =>
    Option.map(known.windowTokens, (windowTokens): ContextReading => {
      const percent = Math.min(
        100,
        Math.floor((known.usedTokens * 100) / windowTokens)
      );
      const compacts = Option.match(known.compactAt, {
        onNone: () => "",
        onSome: (at) => ` Compacts automatically at ${exactTokens(at)}.`,
      });

      return {
        percent,
        label: `${String(percent)}% of ${shortTokens(windowTokens)}`,
        title: `Context window: ${exactTokens(known.usedTokens)} of ${exactTokens(windowTokens)} tokens used after the last response.${compacts}`,
        tone: toneOf(percent),
      };
    })
  );

const TONE_TEXT: Readonly<Record<ContextTone, string>> = {
  calm: "text-ink-3",
  warning: "text-tone-waiting",
  critical: "text-tone-failed",
};

const TONE_FILL: Readonly<Record<ContextTone, string>> = {
  calm: "bg-ink-3",
  warning: "bg-tone-waiting",
  critical: "bg-tone-failed",
};

export const contextMeter = <Msg>(
  h: Html.H<Msg>,
  usage: Option.Option<ContextUsage>
) =>
  Option.match(contextReadingOf(usage), {
    onNone: () => null,
    onSome: (reading) =>
      h.span
        .attrs({
          "data-slot": "context-meter",
          "data-tone": reading.tone,
          title: reading.title,
          role: "meter",
          "aria-label": "Context window used",
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": String(reading.percent),
          "aria-valuetext": reading.label,
        })
        .class(
          "inline-flex shrink-0 items-center gap-1.5 px-1 tabular-nums @max-sm/header:hidden",
          TYPE.micro,
          TONE_TEXT[reading.tone]
        )
        .children(
          h.span
            .class(
              "hidden h-1.5 w-8 overflow-hidden rounded-full bg-select-2 @2xl/header:block"
            )
            .children(
              h.span
                .class("block h-full rounded-full", TONE_FILL[reading.tone])
                .style({ width: `${String(reading.percent)}%` })
            ),
          h.span
            .class("@2xl/header:hidden")
            .children(`${String(reading.percent)}%`),
          h.span.class("@max-2xl/header:hidden").children(reading.label)
        ),
  });
