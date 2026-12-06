// The sheet (the surfaces note's Sheet): every overlay the shell opens (the work and goal
// panels, the scratch overlay, the refresh confirm, the add-project picker, the rename and remove
// dialog) and the catalogue's specimens. It has a title, a close button with its tooltip, a body
// that scrolls on its own (or, for a thread, lays out its own scrolling), and actions at its foot
// that stay in reach of the thumb. On a phone it is always a bottom sheet with a grabber; wider,
// its kind says what it is:
//   - `panel`: a floating panel at the top right of its pane from `sm`, docked to the right edge
//     from `lg` (a brief's fields, a criteria list);
//   - `dialog`: a card under the top of the window from `md` (a confirm, a picker);
//   - `thread`: a tall, wide card from `md` that holds a transcript and its composer (the scratch
//     overlay).
//
// `modalSheet` builds on `effect/ui/kit`'s `Dialog`: top-layer portal, `role="dialog"` (or
// `"alertdialog"`), `aria-modal="true"`, `aria-labelledby`, background made `inert`, scroll lock,
// focus moving in and returning on close, Escape and backdrop press calling `onClose`.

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

/** Where the sheet sits: over the whole page, or over one positioned pane. */
export type SheetPlacement = "viewport" | "contained";

/** What the sheet is from `sm` or `md` up: a side panel, a dialog, or a thread's card. */
export type SheetKind = "panel" | "dialog" | "thread";

/**
 * How the body lays out: `text`, padded words that scroll; `list`, rows and sections with a gap
 * that scroll; `fill`, a body that lays out its own scrolling (a transcript over its composer).
 */
export type SheetLayout = "text" | "list" | "fill";

/** A sheet's id, words, kind and attributes. */
export interface SheetConfig<Msg, R = never> {
  /** The sheet's id, which its title's id derives from. Unique on the page. */
  readonly id: string;
  readonly title: string;
  readonly kind: SheetKind;
  readonly layout: SheetLayout;
  /** Controls in the header between the title and Close: a hint, an action of the sheet's own. */
  readonly headerExtras: ReadonlyArray<Child<Msg, R>>;
  /** The close button's name, which its tooltip repeats. */
  readonly closeLabel: string;
  /** What Close and a tap on the scrim send; none draws no close button (in a pane or a column). */
  readonly onClose: Option.Option<Msg>;
  /**
   * More classes on the panel, for what its kind leaves to the caller (a `dialog`'s height); never
   * one its kind sets.
   */
  readonly panelClass: string;
  /** More attributes on the panel: test ids, hooks. */
  readonly attributes?: Html.Attributes | undefined;
  readonly scrimAttributes?: Html.Attributes | undefined;
  readonly closeAttributes?: Html.Attributes | undefined;
}

/** A plain panel sheet named `title` that nothing closes. Spread over it to configure one. */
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

/** A sheet over the whole page, as a modal dialog: the sheet's config with what `Dialog` needs. */
export interface ModalSheetConfig<Msg, R = never> extends Omit<
  SheetConfig<Msg, R>,
  "onClose"
> {
  /** `alertdialog` for a confirm of something nothing undoes. */
  readonly role: "dialog" | "alertdialog";
  /** Whether the dialog is open; defaults to `true` when mounted conditionally. */
  readonly open?: boolean | undefined;
  /** What Escape, a tap on the scrim and Close send. */
  readonly onClose: Msg;
}

const POSITION: Readonly<Record<SheetPlacement, string>> = {
  viewport: "fixed",
  contained: "absolute",
};

// On the phone, every kind: a bottom sheet with a grabber.
const BOTTOM =
  "flex flex-col overflow-hidden border-stroke-2 bg-surface-overlay text-ink-1 shadow-(--elevation-3) inset-x-0 bottom-0 max-h-[85%] rounded-t-(--radius-large) border-t pb-[env(safe-area-inset-bottom)]";

const KIND: Readonly<Record<SheetKind, string>> = {
  // sm to lg: a floating panel inset from the top right. From lg: docked.
  panel: classNames(
    "sm:inset-x-auto sm:top-(--space-3) sm:right-(--space-3) sm:bottom-auto sm:max-h-[calc(100%-2*var(--space-3))] sm:w-[min(24rem,calc(100%-2*var(--space-3)))] sm:rounded-(--radius-large) sm:border sm:pb-0",
    "lg:top-0 lg:right-0 lg:bottom-0 lg:max-h-none lg:w-[min(24rem,100%)] lg:rounded-none lg:rounded-l-(--radius-large) lg:border-0 lg:border-l"
  ),
  // From md: a card under the top of the window.
  dialog:
    "md:inset-x-(--space-3) md:top-24 md:bottom-auto md:mx-auto md:max-h-[calc(100%-8rem)] md:max-w-lg md:rounded-(--radius-large) md:border md:pb-0",
  // Tall on the phone, so the transcript has room; from md a wide card.
  thread:
    "h-[calc(100%-4rem)] md:inset-x-(--space-8) md:top-18 md:bottom-auto md:mx-auto md:h-[min(35rem,calc(100%-6rem))] md:max-h-none md:max-w-[45rem] md:rounded-(--radius-large) md:border md:pb-0",
};

// The grabber shows while the sheet is a bottom sheet.
const GRABBER: Readonly<Record<SheetKind, string>> = {
  panel: "sm:hidden",
  dialog: "md:hidden",
  thread: "md:hidden",
};

/** The class string of a sheet's panel at `placement`, of `kind`. */
export const sheetClass = (
  placement: SheetPlacement,
  kind: SheetKind = "panel"
): string =>
  classNames(POSITION[placement], "z-(--layer-sheet)", BOTTOM, KIND[kind]);

/** The class string of the scrim behind a sheet at `placement`. */
export const scrimClass = (placement: SheetPlacement): string =>
  classNames(POSITION[placement], "inset-0 z-(--layer-scrim) bg-scrim");

/** The column beside a page from `lg`: the sheet's parts, docked, on the page's ground. */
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

/** The close button: a ghost icon button with its name as a tooltip. */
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

/** The panel's insides: grabber, header with the title and the close button, body, actions. */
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

/** A sheet drawn open inside a positioned pane: scrim, then the panel. Not modal. */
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

/** The sheet's parts as a column beside the page (from `lg`): a named region, not modal. */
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

/**
 * A sheet over the whole page, as a real modal dialog (`effect/ui/kit` `Dialog`).
 * Draw nothing in its place (or set `open: false`) to close it; focus returns to what held it.
 * Callers that want initial focus on a specific control (rather than the header's Close button)
 * mark that control with `autofocus`.
 */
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

/**
 * A modal sheet where `placement` says: over the whole page as a dialog (`modalSheet`), or in a
 * positioned pane as the catalogue's specimen (`sheet`), closed by the same Message.
 */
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
