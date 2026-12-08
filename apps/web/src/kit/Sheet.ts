import { Function, Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import type { DialogDismissReason } from "effect/ui/kit";

import { buttonDefaults, IconButton } from "./Button.ts";
import { classNames, TYPE, WEIGHT_STRONG } from "./Classes.ts";
import { Icon } from "./Icons.ts";

export type SheetKind = "panel" | "dialog";

export type SheetLayout = "text" | "list" | "fill";

export interface SheetConfig<
  Msg,
  Body extends View.Children<Msg>,
  Actions extends View.Children<Msg>,
> {
  readonly id: string;
  readonly title: string;
  readonly kind: SheetKind;
  readonly layout: SheetLayout;
  readonly role: "dialog" | "alertdialog";
  readonly open: boolean;
  readonly closeLabel: string;
  readonly onClose: (reason: DialogDismissReason) => Msg;
  readonly body: Body;
  readonly actions: Actions;
}

const BOTTOM =
  "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex max-h-[85%] flex-col overflow-hidden rounded-t-(--radius-large) border-t border-stroke-2 bg-surface-overlay pb-[env(safe-area-inset-bottom)] text-ink-1 outline-none";

const KIND: Readonly<Record<SheetKind, string>> = {
  panel: classNames(
    "sm:inset-x-auto sm:top-(--space-3) sm:right-(--space-3) sm:bottom-auto sm:max-h-[calc(100%-2*var(--space-3))] sm:w-[min(24rem,calc(100%-2*var(--space-3)))] sm:rounded-(--radius-large) sm:border sm:pb-0",
    "lg:top-0 lg:right-0 lg:bottom-0 lg:max-h-none lg:w-[min(24rem,100%)] lg:rounded-none lg:rounded-l-(--radius-large) lg:border-0 lg:border-l"
  ),
  dialog:
    "md:inset-x-(--space-3) md:top-24 md:bottom-auto md:mx-auto md:max-h-[calc(100%-8rem)] md:max-w-lg md:rounded-(--radius-large) md:border md:pb-0",
};

const GRABBER: Readonly<Record<SheetKind, string>> = {
  panel: "sm:hidden",
  dialog: "md:hidden",
};

const BODY: Readonly<Record<SheetLayout, string>> = {
  text: classNames(
    "min-h-0 flex-1 overflow-y-auto overscroll-contain p-(--space-4) text-ink-2",
    TYPE.body
  ),
  list: "flex min-h-0 flex-1 flex-col gap-(--space-3) overflow-y-auto overscroll-contain p-(--space-2)",
  fill: "flex min-h-0 flex-1 flex-col",
};

export const sheetClass = (kind: SheetKind): string =>
  classNames(BOTTOM, KIND[kind]);

export const SCRIM_CLASS = "fixed inset-0 z-(--layer-scrim) bg-scrim";

const TITLE_CLASS = classNames(
  "min-w-0 flex-1 truncate",
  TYPE.title,
  WEIGHT_STRONG
);

export const Sheet = <
  Msg,
  Body extends View.Children<Msg>,
  Actions extends View.Children<Msg>,
>(
  h: Html.H<Msg>,
  config: SheetConfig<Msg, Body, Actions>
) =>
  Dialog(h, {
    key: config.id,
    props: { id: config.id, open: config.open, modal: true },
    onEmit: {
      RequestedOpen: Function.constUndefined,
      RequestedClose: ({ reason }) => config.onClose(reason),
      Settled: Function.constUndefined,
    },
    view: (dialog) => {
      const portal = dialog.portal(h.div);

      if (portal === undefined) {
        return h.div.class("contents");
      }

      return portal
        .attrs({ "data-slot": "sheet", "data-kind": config.kind })
        .children(
          dialog
            .backdrop(h.div)
            ?.attr("data-slot", "sheet-scrim")
            .class(SCRIM_CLASS),
          dialog
            .popup(h.div)
            .attr("role", config.role)
            .class(sheetClass(config.kind))
            .children(
              h.div
                .attr("aria-hidden", "true")
                .class(
                  "mx-auto mt-(--space-2) h-1 w-9 shrink-0 rounded-(--radius-round) bg-stroke-2",
                  GRABBER[config.kind]
                ),
              h.header
                .class(
                  "flex min-h-13 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 py-(--space-2) ps-(--space-4) pe-(--space-2)"
                )
                .children(
                  dialog.title(h.h2).class(TITLE_CLASS).children(config.title),
                  IconButton(
                    h,
                    {
                      ...buttonDefaults<Msg>(),
                      variant: "ghost",
                      element: Option.some(dialog.close(h.button)),
                    },
                    config.closeLabel,
                    Icon(h, "X")
                  )
                ),
              h.div
                .attr("data-slot", "sheet-body")
                .class(BODY[config.layout])
                .children(config.body),
              h.footer
                .class(
                  "flex shrink-0 flex-wrap items-center justify-end gap-(--space-2) border-t border-stroke-1 p-(--space-3) empty:hidden"
                )
                .children(config.actions)
            )
        );
    },
  });
