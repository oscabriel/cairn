import { Duration, Effect, Option, Schema } from "effect";
import type { View } from "effect/ui";
import { Command } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Button, buttonDefaults, IconButton } from "./Button.ts";
import { TYPE } from "./Classes.ts";
import { Icon } from "./Icons.ts";

export const TOAST_TIMEOUT_MS = 5000;

export const ToastTimeout = Command.make(
  "Toast.timeout",
  { args: { timeoutMs: Schema.Finite }, mode: "switch" },
  ({ timeoutMs }) => Effect.sleep(Duration.millis(timeoutMs))
);

export const toastTimeout = <Msg>(timeoutMs: number, onTimeout: Msg) =>
  ToastTimeout.make({ timeoutMs }).pipe(Command.map(() => onTimeout));

export interface ToastAction<Msg> {
  readonly label: string;
  readonly onPress: Msg;
  readonly isBusy: boolean;
}

export interface ToastContent<Msg> {
  readonly text: string;
  readonly action: ToastAction<Msg>;
  readonly onDismiss: Msg;
  readonly problem: Option.Option<string>;
}

export const toastRegion = <Msg, R = never>(
  h: Html.H<Msg>,
  label: string,
  content: View.Content<Msg, R> | false
) =>
  h.div
    .attrs({
      "data-slot": "toast-region",
      role: "status",
      "aria-live": "polite",
      "aria-label": label,
    })
    .children(content);

export const toastNotice = <Msg>(h: Html.H<Msg>, content: ToastContent<Msg>) =>
  h.div
    .attr("data-slot", "toast")
    .class(
      "flex min-w-0 flex-wrap items-center gap-x-(--space-2) gap-y-(--space-1) rounded-(--radius-medium) bg-surface-overlay px-(--space-2-5,0.625rem) py-(--space-1-5) text-ink-1 shadow-(--elevation-3)",
      TYPE.small
    )
    .children(
      h.p.class("min-w-0 flex-1 basis-32 truncate").children(content.text),
      h.span
        .class("ms-auto inline-flex shrink-0 items-center gap-0.5")
        .children(
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              isBusy: content.action.isBusy,
              onPress: Option.some(content.action.onPress),
            },
            [content.action.label]
          ),
          IconButton(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(content.onDismiss),
            },
            "Dismiss",
            Icon(h, "X", "small")
          )
        ),
      Option.isSome(content.problem) &&
        h.p
          .attr("role", "alert")
          .class("basis-full text-tone-failed")
          .children(content.problem.value)
    );
