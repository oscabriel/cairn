import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Field as KitField, Input } from "effect/ui/kit";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_WITHIN_RING,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { StatusGlyph } from "./Icons.ts";

export type FieldKind = "text" | "password" | "url";

export interface FieldConfig<Msg> {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly kind: FieldKind;
  readonly placeholder: Option.Option<string>;
  readonly hint: Option.Option<string>;
  readonly error: Option.Option<string>;
  readonly isDisabled: boolean;
  readonly onInput: (value: string) => Msg;
}

export const fieldDefaults = <Msg>(
  key: string,
  label: string,
  value: string,
  onInput: (value: string) => Msg
): FieldConfig<Msg> => ({
  key,
  label,
  value,
  kind: "text",
  placeholder: Option.none(),
  hint: Option.none(),
  error: Option.none(),
  isDisabled: false,
  onInput,
});

const SHELL = classNames(
  "flex min-w-0 items-center gap-(--space-2) rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-(--space-2) text-ink-1 hover:border-stroke-focus/60 data-invalid:border-tone-failed data-disabled:cursor-not-allowed data-disabled:opacity-50",
  FOCUS_WITHIN_RING,
  FEEDBACK_MOTION
);

const CONTROL = classNames(
  "h-9 min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3 disabled:cursor-not-allowed",
  TYPE.ui,
  HIT_HEIGHT
);

export const TextField = <Msg>(h: Html.H<Msg>, config: FieldConfig<Msg>) =>
  KitField(h, {
    key: config.key,
    props: {
      invalid: Option.isSome(config.error),
      disabled: config.isDisabled,
      described: Option.isSome(config.hint) && Option.isNone(config.error),
    },
    view: (field) =>
      field
        .root(h.div.attr("data-slot", "field"))
        .class("flex min-w-0 flex-col gap-(--space-1-5)")
        .children(
          field
            .label(h.label)
            .class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
            .children(config.label),
          field
            .focusWithin(h.div.attr("data-slot", "field-shell"))
            .class(SHELL)
            .children(
              Input(h, {
                element: field.control(
                  h.input
                    .attr("type", config.kind)
                    .attr(
                      "placeholder",
                      Option.getOrUndefined(config.placeholder)
                    )
                ),
                props: { value: config.value },
                onUpdate: ({ value }) => config.onInput(value),
              }).class(CONTROL)
            ),
          Option.isSome(config.hint) &&
            Option.isNone(config.error) &&
            field
              .description(h.p)
              ?.class("text-ink-2", TYPE.small)
              .children(config.hint.value),
          Option.isSome(config.error) &&
            field
              .error(h.p)
              ?.class(
                "flex items-start gap-(--space-1) text-tone-failed",
                TYPE.small
              )
              .children(
                StatusGlyph(h, "failed", "small"),
                h.span(config.error.value)
              )
        ),
  });
