import { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import type { BrainId } from "@cairn/domain/Ids";
import { Function, Schema } from "effect";
import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { htmlRenderFrame } from "./HtmlRenderFrame.ts";
import type { FrameImage } from "./HtmlRenderFrame.ts";

export const HTML_ZOOM_MIN = 0.5;

export const HTML_ZOOM_MAX = 2;

export const HTML_ZOOM_STEP = 0.25;

export const HtmlRenderView = Schema.Struct({
  render: HtmlRenderRef,
  zoom: Schema.Finite,
});

export type HtmlRenderView = typeof HtmlRenderView.Type;

export const htmlZoomBy = (zoom: number, step: number): number =>
  step === 0
    ? 1
    : Math.min(
        HTML_ZOOM_MAX,
        Math.max(
          HTML_ZOOM_MIN,
          Math.round((zoom + step * HTML_ZOOM_STEP) * 4) / 4
        )
      );

export const htmlZoomKey = (payload: {
  readonly key: string;
  readonly alt: boolean;
  readonly composing: boolean;
}): number | undefined => {
  if (payload.composing || payload.alt) {
    return undefined;
  }

  const steps: Readonly<Record<string, number>> = {
    "+": 1,
    "=": 1,
    "-": -1,
    "0": 0,
  };

  return steps[payload.key];
};

export const zoomPercent = (zoom: number): string =>
  `${String(Math.round(zoom * 100))}%`;

export interface HtmlRenderDialogActions<Msg> {
  readonly brainId: BrainId;
  readonly onClose: Msg;
  readonly onZoom: (zoom: number) => Msg;
  readonly onOpenImage: (image: FrameImage) => Msg;
}

const controlButton = <Msg>(
  h: Html.H<Msg>,
  label: string,
  icon: IconName,
  message: Msg,
  disabled: boolean
) =>
  h.button
    .attrs({ type: "button", "aria-label": label, title: label })
    .disabled(disabled)
    .class(
      classNames(
        "inline-flex size-8 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-2 hover:text-ink-1 disabled:cursor-not-allowed disabled:opacity-40",
        FOCUS_RING
      )
    )
    .on("click", message)
    .children(Icon(h, icon));

const divider = <Msg>(h: Html.H<Msg>) =>
  h.span.class("mx-1 h-4 w-px bg-stroke-2").attr("aria-hidden", "true");

export const htmlRenderDialogView = <Msg>(
  h: Html.H<Msg>,
  view: HtmlRenderView,
  actions: HtmlRenderDialogActions<Msg>
) =>
  Dialog(h, {
    key: "html-render-dialog",
    props: { open: true, modal: true },
    onEmit: {
      RequestedOpen: Function.constUndefined,
      RequestedClose: () => actions.onClose,
      Settled: Function.constUndefined,
    },
    view: (dialog) => {
      const portal = dialog.portal(h.div);

      if (portal === undefined) {
        return h.div.class("contents");
      }

      return portal.attr("data-slot", "html-render-dialog-portal").children(
        dialog
          .backdrop(h.div)
          ?.class(
            "fixed inset-0 z-(--layer-popover) bg-scrim backdrop-blur-sm"
          ),
        dialog
          .popup(h.div)
          .attrs({
            "data-slot": "html-render-dialog",
            "aria-label": view.render.title,
          })
          .class(
            "fixed inset-0 z-(--layer-popover) flex flex-col bg-surface-ground outline-none sm:inset-(--space-5) sm:rounded-(--radius-large) sm:border sm:border-stroke-1 sm:shadow-(--elevation-3)"
          )
          .on(
            "keydown",
            (payload) => {
              const step = htmlZoomKey(payload);

              return step === undefined
                ? undefined
                : actions.onZoom(htmlZoomBy(view.zoom, step));
            },
            { preventDefault: true }
          )
          .children(
            h.div
              .class(
                "flex min-w-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-3) py-(--space-2)"
              )
              .children(
                dialog
                  .title(h.h2)
                  .class("min-w-0 flex-1 truncate text-ink-1", TYPE.ui)
                  .children(view.render.title),
                h.div
                  .attrs({ role: "toolbar", "aria-label": "Page controls" })
                  .class("flex shrink-0 items-center gap-1")
                  .children(
                    controlButton(
                      h,
                      "Zoom out",
                      "ZoomOut",
                      actions.onZoom(htmlZoomBy(view.zoom, -1)),
                      view.zoom <= HTML_ZOOM_MIN
                    ),
                    h.button
                      .attrs({
                        type: "button",
                        "data-slot": "html-render-zoom",
                        "aria-label": "Reset zoom",
                        title: "Reset zoom",
                      })
                      .class(
                        classNames(
                          "min-w-12 cursor-pointer rounded-(--radius-small) px-1 py-1 text-center text-ink-2 tabular-nums hover:bg-select-2 hover:text-ink-1",
                          FOCUS_RING,
                          TYPE.small
                        )
                      )
                      .on("click", actions.onZoom(1))
                      .children(zoomPercent(view.zoom)),
                    controlButton(
                      h,
                      "Zoom in",
                      "ZoomIn",
                      actions.onZoom(htmlZoomBy(view.zoom, 1)),
                      view.zoom >= HTML_ZOOM_MAX
                    ),
                    divider(h),
                    dialog
                      .close(h.button)
                      .attrs({
                        type: "button",
                        "aria-label": "Close",
                        title: "Close",
                      })
                      .class(
                        classNames(
                          "inline-flex size-8 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-2 hover:text-ink-1",
                          FOCUS_RING
                        )
                      )
                      .children(Icon(h, "X"))
                  )
              ),
            h.div
              .attr("data-slot", "html-render-stage")
              .class("relative min-h-0 flex-1 overflow-hidden")
              .children(
                h.div
                  .attr("data-slot", "html-render-zoomed")
                  .class("absolute top-0 left-0 origin-top-left")
                  .style({
                    width: `${String(100 / view.zoom)}%`,
                    height: `${String(100 / view.zoom)}%`,
                    transform: `scale(${String(view.zoom)})`,
                  })
                  .children(
                    htmlRenderFrame(h, {
                      brainId: actions.brainId,
                      render: view.render,
                      sizing: "fill",
                      onOpenImage: actions.onOpenImage,
                    })
                  )
              )
          )
      );
    },
  });
