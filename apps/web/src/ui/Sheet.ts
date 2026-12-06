import { Function, Option } from "effect";
import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import type { ButtonElement } from "effect/ui/kit";

import { buttonDefaults } from "./Button.ts";
import type { Child } from "./Child.ts";
import { TYPE, WEIGHT_STRONG } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import { glyph } from "./Glyph.ts";
import { iconButtonWithTooltip } from "./IconButton.ts";
import { X } from "./Phosphor.ts";

export type SheetPlacement = "viewport" | "contained";

export type SheetKind = "panel" | "dialog" | "thread";

export type SheetLayout = "text" | "list" | "fill";

export interface SheetConfig<Msg, R = never> {
  readonly id: string;
  readonly title: string;
  readonly kind: SheetKind;
  readonly layout: SheetLayout;
  readonly headerExtras: ReadonlyArray<Child<Msg, R>>;
  readonly closeLabel: string;
  readonly onClose: Option.Option<Msg>;
  readonly panelClass: string;
  readonly attributes?: Html.Attributes | undefined;
  readonly scrimAttributes?: Html.Attributes | undefined;
  readonly closeAttributes?: Html.Attributes | undefined;
}

export const sheetDefaults = <Msg, R = never>(
  id: string,
  title: string
): SheetConfig<Msg, R> => ({
  id,
  title,
  kind: "panel",
  layout: "text",
  headerExtras: [],
  closeLabel: "Close",
  onClose: Option.none(),
  panelClass: "",
});

export interface ModalSheetConfig<Msg, R = never> extends Omit<
  SheetConfig<Msg, R>,
  "onClose"
> {
  readonly role: "dialog" | "alertdialog";
  readonly open?: boolean | undefined;
  readonly onClose: Msg;
}

const POSITION: Readonly<Record<SheetPlacement, string>> = {
  viewport: "fixed",
  contained: "absolute",
};

const BOTTOM =
  "flex flex-col overflow-hidden border-stroke-2 bg-surface-overlay text-ink-1 shadow-(--elevation-3) inset-x-0 bottom-0 max-h-[85%] rounded-t-(--radius-large) border-t pb-[env(safe-area-inset-bottom)]";

const KIND: Readonly<Record<SheetKind, string>> = {
  panel: classNames(
    "sm:inset-x-auto sm:top-(--space-3) sm:right-(--space-3) sm:bottom-auto sm:max-h-[calc(100%-2*var(--space-3))] sm:w-[min(24rem,calc(100%-2*var(--space-3)))] sm:rounded-(--radius-large) sm:border sm:pb-0",
    "lg:top-0 lg:right-0 lg:bottom-0 lg:max-h-none lg:w-[min(24rem,100%)] lg:rounded-none lg:rounded-l-(--radius-large) lg:border-0 lg:border-l"
  ),
  dialog:
    "md:inset-x-(--space-3) md:top-24 md:bottom-auto md:mx-auto md:max-h-[calc(100%-8rem)] md:max-w-lg md:rounded-(--radius-large) md:border md:pb-0",
  thread:
    "h-[calc(100%-4rem)] md:inset-x-(--space-8) md:top-18 md:bottom-auto md:mx-auto md:h-[min(35rem,calc(100%-6rem))] md:max-h-none md:max-w-[45rem] md:rounded-(--radius-large) md:border md:pb-0",
};

const GRABBER: Readonly<Record<SheetKind, string>> = {
  panel: "sm:hidden",
  dialog: "md:hidden",
  thread: "md:hidden",
};

export const sheetClass = (
  placement: SheetPlacement,
  kind: SheetKind = "panel"
): string =>
  classNames(POSITION[placement], "z-(--layer-sheet)", BOTTOM, KIND[kind]);

export const scrimClass = (placement: SheetPlacement): string =>
  classNames(POSITION[placement], "inset-0 z-(--layer-scrim) bg-scrim");

const COLUMN_CLASS =
  "flex w-[22rem] min-w-0 shrink-0 flex-col overflow-hidden border-l border-stroke-1 bg-surface-ground text-ink-1";

const BODY: Readonly<Record<SheetLayout, string>> = {
  text: classNames(
    "min-h-0 flex-1 overflow-y-auto overscroll-contain p-(--space-4) text-ink-2",
    TYPE.body
  ),
  list: "flex min-h-0 flex-1 flex-col gap-(--space-3) overflow-y-auto overscroll-contain p-(--space-2)",
  fill: "flex min-h-0 flex-1 flex-col",
};

const TITLE_CLASS = classNames(
  "min-w-0 flex-1 truncate",
  TYPE.title,
  WEIGHT_STRONG
);

const closeButton = <Msg, R = never>(
  h: Html.H<Msg>,
  config: Pick<SheetConfig<Msg, R>, "closeLabel" | "closeAttributes">,
  onClose: Option.Option<Msg>,
  element?: ButtonElement<Msg, R>
) =>
  iconButtonWithTooltip(
    h,
    {
      ...buttonDefaults<Msg, R>(),
      variant: "ghost",
      onClick: onClose,
      label: config.closeLabel,
      element,
      attributes: config.closeAttributes,
    },
    glyph(h, X, "x", "regular"),
    "end"
  );

const panelInsides = <Msg, R = never>(
  h: Html.H<Msg>,
  config: Pick<SheetConfig<Msg, R>, "kind" | "layout" | "headerExtras">,
  title: Child<Msg, R>,
  close: Option.Option<Child<Msg, R>>,
  body: ReadonlyArray<Child<Msg, R>>,
  actions: ReadonlyArray<Child<Msg, R>>
): ReadonlyArray<Child<Msg, R>> => [
  h.div
    .attr("aria-hidden", "true")
    .class(
      "mx-auto mt-(--space-2) h-1 w-9 shrink-0 rounded-(--radius-round) bg-stroke-2",
      GRABBER[config.kind]
    ),
  h.header
    .class(
      "flex min-h-13 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 py-(--space-2) ps-(--space-4) pe-(--space-2) lg:min-h-14"
    )
    .children(title, ...config.headerExtras, Option.getOrUndefined(close)),
  h.div
    .attr("data-slot", "sheet-body")
    .class(BODY[config.layout])
    .children(...body),
  actions.length > 0 &&
    h.footer
      .class(
        "flex shrink-0 flex-wrap items-center justify-end gap-(--space-2) border-t border-stroke-1 p-(--space-3)"
      )
      .children(...actions),
];

export const sheet = <Msg, R = never>(
  h: Html.H<Msg>,
  config: SheetConfig<Msg, R>,
  body: ReadonlyArray<Child<Msg, R>>,
  actions: ReadonlyArray<Child<Msg, R>>
) => {
  const titleId = `${config.id}-title`;

  let scrim = h.div
    .attr("data-slot", "sheet-scrim")
    .attr("aria-hidden", "true");

  if (Option.isSome(config.onClose)) {
    scrim = scrim.on("click", config.onClose.value);
  }

  if (config.scrimAttributes !== undefined) {
    scrim = scrim.attrs(config.scrimAttributes);
  }

  const panelBase = h.div.id(config.id).attrs({
    role: "dialog",
    "aria-labelledby": titleId,
  });

  const panel = (
    config.attributes === undefined
      ? panelBase
      : panelBase.attrs(config.attributes)
  )
    .class(sheetClass("contained", config.kind), config.panelClass)
    .children(
      ...panelInsides(
        h,
        config,
        h.h2.id(titleId).class(TITLE_CLASS).children(config.title),
        Option.map(config.onClose, (message) =>
          closeButton(h, config, Option.some(message))
        ),
        body,
        actions
      )
    );

  return h.div
    .attr("data-slot", "sheet")
    .attr("data-placement", "contained")
    .class("contents")
    .children(scrim.class(scrimClass("contained")), panel);
};

export const sideColumn = <Msg, R = never>(
  h: Html.H<Msg>,
  config: SheetConfig<Msg, R>,
  body: ReadonlyArray<Child<Msg, R>>,
  actions: ReadonlyArray<Child<Msg, R>>
) => {
  const titleId = `${config.id}-title`;

  const base = h.aside
    .id(config.id)
    .attr("data-slot", "sheet")
    .attr("data-placement", "column")
    .attr("aria-labelledby", titleId);

  return (
    config.attributes === undefined ? base : base.attrs(config.attributes)
  )
    .class(COLUMN_CLASS)
    .children(
      ...panelInsides(
        h,
        config,
        h.h2.id(titleId).class(TITLE_CLASS).children(config.title),
        Option.map(config.onClose, (message) =>
          closeButton(h, config, Option.some(message))
        ),
        body,
        actions
      )
    );
};

export const modalSheet = <Msg, R = never>(
  h: Html.H<Msg>,
  config: ModalSheetConfig<Msg, R>,
  body: ReadonlyArray<Child<Msg, R>>,
  actions: ReadonlyArray<Child<Msg, R>>
) =>
  Dialog(h, {
    key: config.id,
    props: {
      id: config.id,
      open: config.open ?? true,
      modal: true,
    },
    onEmit: {
      RequestedOpen: Function.constUndefined,
      RequestedClose: () => config.onClose,
      Settled: Function.constUndefined,
    },
    view: (dialog) => {
      const portal = dialog.portal(h.div);

      if (portal === undefined) {
        return h.div.class("contents");
      }

      const rawBackdrop = dialog.backdrop(h.div);

      const backdrop =
        rawBackdrop === undefined
          ? null
          : (config.scrimAttributes === undefined
              ? rawBackdrop.attr("data-slot", "sheet-scrim")
              : rawBackdrop
                  .attr("data-slot", "sheet-scrim")
                  .attrs(config.scrimAttributes)
            ).class(scrimClass("viewport"));

      const popupBase = dialog.popup(h.div).attr("role", config.role);

      const popup = (
        config.attributes === undefined
          ? popupBase
          : popupBase.attrs(config.attributes)
      )
        .class(sheetClass("viewport", config.kind), config.panelClass)
        .children(
          ...panelInsides(
            h,
            config,
            dialog.title(h.h2).class(TITLE_CLASS).children(config.title),
            Option.some(
              closeButton(h, config, Option.none(), dialog.close(h.button))
            ),
            body,
            actions
          )
        );

      return portal
        .attr("data-slot", "sheet")
        .attr("data-placement", "viewport")
        .children(backdrop, popup);
    },
  });

export const placedSheet = <Msg, R = never>(
  h: Html.H<Msg>,
  placement: SheetPlacement,
  config: ModalSheetConfig<Msg, R>,
  body: ReadonlyArray<Child<Msg, R>>,
  actions: ReadonlyArray<Child<Msg, R>>
) =>
  placement === "viewport"
    ? modalSheet(h, config, body, actions)
    : sheet(
        h,
        { ...config, onClose: Option.some(config.onClose) },
        body,
        actions
      );
