import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type { Child } from "./Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_WITHIN_RING,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import { statusGlyph } from "./Glyph.ts";

export interface FieldConfig<Msg = never, R = never> {
  readonly id: string;
  readonly label: string;
  readonly hint: Option.Option<string>;
  readonly error: Option.Option<string>;
  readonly isDisabled: boolean;
  readonly leading: Option.Option<Child<Msg, R>>;
  readonly trailing: ReadonlyArray<Child<Msg, R>>;
  readonly shellAttributes?: Html.Attributes | undefined;
}

export const fieldDefaults = <Msg = never, R = never>(
  id: string,
  label: string
): FieldConfig<Msg, R> => ({
  id,
  label,
  hint: Option.none(),
  error: Option.none(),
  isDisabled: false,
  leading: Option.none(),
  trailing: [],
});

export interface ControlConfig<Msg> {
  readonly value: string;
  readonly placeholder: Option.Option<string>;
  readonly onInput: Option.Option<(value: string) => Msg>;
}

const SHELL = classNames(
  "flex min-w-0 items-center gap-(--space-2) rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-(--space-2) text-ink-1 hover:border-stroke-focus/60 data-hover:border-stroke-focus/60 data-invalid:border-tone-failed data-disabled:cursor-not-allowed data-disabled:opacity-50 [&>[data-glyph]]:text-ink-3 [&>svg]:text-ink-3",
  FOCUS_WITHIN_RING,
  FEEDBACK_MOTION
);

const CONTROL = classNames(
  "min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3 disabled:cursor-not-allowed",
  TYPE.ui
);

const describedById = <Msg, R>(
  config: FieldConfig<Msg, R>
): string | undefined => {
  if (Option.isSome(config.error)) {
    return `${config.id}-error`;
  }

  return Option.isSome(config.hint) ? `${config.id}-hint` : undefined;
};

const frame = <Msg, R = never>(
  h: Html.H<Msg>,
  field: FieldConfig<Msg, R>,
  shellAlign: string,
  control: Child<Msg, R>
) => {
  let shell = h.div
    .attr("data-slot", "field-shell")
    .attr("data-invalid", Option.isSome(field.error) ? "" : undefined)
    .attr("data-disabled", field.isDisabled ? "" : undefined);

  if (field.shellAttributes !== undefined) {
    shell = shell.attrs(field.shellAttributes);
  }

  return h.div
    .attr("data-slot", "field")
    .class("flex min-w-0 flex-col gap-(--space-1-5)")
    .children(
      h.label
        .attr("for", field.id)
        .class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
        .children(field.label),
      shell
        .class(SHELL, shellAlign)
        .children(
          Option.getOrUndefined(field.leading),
          control,
          ...field.trailing
        ),
      Option.match(field.error, {
        onNone: () =>
          Option.match(field.hint, {
            onNone: () => null,
            onSome: (hint) =>
              h.p
                .id(`${field.id}-hint`)
                .class("text-ink-2", TYPE.small)
                .children(hint),
          }),
        onSome: (error) =>
          h.p
            .id(`${field.id}-error`)
            .class(
              "flex items-start gap-(--space-1) text-tone-failed",
              TYPE.small
            )
            .children(statusGlyph(h, "failed", "small"), h.span(error)),
      })
    );
};

export const inputField = <Msg, R = never>(
  h: Html.H<Msg>,
  field: FieldConfig<Msg, R>,
  control: ControlConfig<Msg>
) => {
  let input = h.input
    .id(field.id)
    .attr("type", "text")
    .value(control.value)
    .disabled(field.isDisabled)
    .attr("aria-invalid", Option.isSome(field.error) ? "true" : undefined)
    .attr("aria-describedby", describedById(field))
    .attr("placeholder", Option.getOrUndefined(control.placeholder))
    .class(CONTROL, "h-9", HIT_HEIGHT);

  if (Option.isSome(control.onInput)) {
    const onInput = control.onInput.value;

    input = input.on("input", ({ value }) => onInput(value));
  }

  return frame(h, field, "", input);
};

export const textareaField = <Msg, R = never>(
  h: Html.H<Msg>,
  field: FieldConfig<Msg, R>,
  control: ControlConfig<Msg>,
  rows: number
) => {
  let textarea = h.textarea
    .id(field.id)
    .attr("rows", String(rows))
    .value(control.value)
    .disabled(field.isDisabled)
    .attr("aria-invalid", Option.isSome(field.error) ? "true" : undefined)
    .attr("aria-describedby", describedById(field))
    .attr("placeholder", Option.getOrUndefined(control.placeholder))
    .class(CONTROL, "resize-y py-(--space-2)");

  if (Option.isSome(control.onInput)) {
    const onInput = control.onInput.value;

    textarea = textarea.on("input", ({ value }) => onInput(value));
  }

  return frame(h, field, "items-start", textarea);
};
