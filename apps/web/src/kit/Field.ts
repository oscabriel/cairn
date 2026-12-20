import { Option } from "effect";
import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Field as KitField, Input } from "effect/ui/kit";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_WITHIN_RING,
  HIT_HEIGHT,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "./Classes.ts";
import { StatusGlyph } from "./Icons.ts";

export type FieldKind =
  | "text"
  | "password"
  | "url"
  | "number"
  | "time"
  | "datetime-local";

export type FieldContent = "words" | "identifier" | "path";

export type FieldEnter = "done" | "go";

export interface FieldConfig<Msg> {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly kind: FieldKind;
  readonly holds: FieldContent;
  readonly enter: Option.Option<FieldEnter>;
  readonly placeholder: Option.Option<string>;
  readonly hint: Option.Option<string>;
  readonly error: Option.Option<string>;
  readonly isDisabled: boolean;
  readonly keepsOutOfPasswordManagers: boolean;
  readonly trailing: Option.Option<View.Input<Msg>>;
  readonly inputRef: Option.Option<Renderer.Ref<HTMLInputElement>>;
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
  holds: "words",
  enter: Option.none(),
  placeholder: Option.none(),
  hint: Option.none(),
  error: Option.none(),
  isDisabled: false,
  keepsOutOfPasswordManagers: false,
  trailing: Option.none(),
  inputRef: Option.none(),
  onInput,
});

const SHELL = classNames(
  "flex min-w-0 items-center gap-(--space-2) rounded-(--radius-small) bg-select-2 px-(--space-2-5,0.625rem) text-ink-1 hover:bg-select-3 data-invalid:shadow-[inset_0_0_0_1px_var(--tone-failed)] data-disabled:cursor-not-allowed data-disabled:opacity-45",
  FOCUS_WITHIN_RING,
  FEEDBACK_MOTION
);

const optedOut = (kept: boolean): string | undefined =>
  kept ? "true" : undefined;

const typedExactly = (holds: FieldContent): Readonly<Record<string, string>> =>
  holds === "words"
    ? {}
    : {
        autocapitalize: "none",
        autocorrect: "off",
        spellcheck: "false",
        ...(holds === "path" ? { inputmode: "url" } : {}),
      };

const CONTROL = classNames(
  "h-8 min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3 disabled:cursor-not-allowed",
  TYPE.ui,
  HIT_HEIGHT,
  TOUCH_INPUT_TEXT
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
        .class("flex min-w-0 flex-col gap-(--space-1)")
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
                  Option.match(config.inputRef, {
                    onNone: () => h.input,
                    onSome: (ref) => h.input.ref(ref),
                  })
                    .attr("type", config.kind)
                    .attrs(typedExactly(config.holds))
                    .attr("enterkeyhint", Option.getOrUndefined(config.enter))
                    .attr(
                      "placeholder",
                      Option.getOrUndefined(config.placeholder)
                    )
                    .attr(
                      "autocomplete",
                      config.keepsOutOfPasswordManagers ? "off" : undefined
                    )
                    .attr(
                      "data-1p-ignore",
                      optedOut(config.keepsOutOfPasswordManagers)
                    )
                    .attr(
                      "data-lpignore",
                      optedOut(config.keepsOutOfPasswordManagers)
                    )
                    .attr(
                      "data-bwignore",
                      optedOut(config.keepsOutOfPasswordManagers)
                    )
                ),
                props: { value: config.value },
                onUpdate: ({ value }) => config.onInput(value),
              }).class(CONTROL),
              Option.getOrNull(config.trailing)
            ),
          Option.isSome(config.hint) &&
            Option.isNone(config.error) &&
            field
              .description(h.p)
              ?.class("text-ink-3", TYPE.small)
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
