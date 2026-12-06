// The input and textarea shells: a visible label, the shell around the control (its stroke,
// ground and focus ring, with an optional leading glyph and trailing actions), and below it a hint
// or, when the value is refused, an error with its mark. The control draws no ring of its own; the
// shell draws one while the control has focus. States: rest, hover, focus, disabled, invalid.
//
// The composer is not built on these: its editor and its keys are its own (`composer/Editor.ts`).
// These are for the short fields phase 2 asks for: a question's custom answer, a budget, a
// workflow's run-on-one item.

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

/** A field's words and state, shared by the input and textarea shells. */
export interface FieldConfig<Msg = never, R = never> {
  /** The control's id; the label, hint and error ids derive from it. Unique on the page. */
  readonly id: string;
  readonly label: string;
  /** Help under the shell, shown while there is no error. */
  readonly hint: Option.Option<string>;
  /** Why the value is refused; some marks the field invalid. */
  readonly error: Option.Option<string>;
  readonly isDisabled: boolean;
  /** A glyph inside the shell before the control. */
  readonly leading: Option.Option<Child<Msg, R>>;
  /** Actions inside the shell after the control: a clear or a send button. */
  readonly trailing: ReadonlyArray<Child<Msg, R>>;
  /** More attributes on the shell: `data-hover` and `data-focus` in the catalogue. */
  readonly shellAttributes?: Html.Attributes | undefined;
}

/** A field with no hint, error, glyph or actions. Spread over it to configure one. */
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

/** The control's value and what typing sends. */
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

/** A one-line field: label, shell with an input, and its hint or error. */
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

/** A multi-line field: label, shell with a textarea of `rows` lines, and its hint or error. */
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
