import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Function, Option, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { AnnotationTarget, ImageAnnotationNoDeps } from "./ImageAnnotation.ts";
import { LoadTranscriptImage } from "./TranscriptImage.ts";

export const LightboxImage = UiSchema.TaggedEnum({
  Transcript: {
    entryId: Schema.Finite,
    index: Schema.Finite,
    alt: Schema.String,
  },
  Remote: { url: Schema.String, alt: Schema.String },
});

export type LightboxImage = typeof LightboxImage.Type;

export const Lightbox = Schema.Struct({
  images: Schema.Array(LightboxImage),
  index: Schema.Finite,
  zoom: Schema.Finite,
});

export type Lightbox = typeof Lightbox.Type;

export const FIT_ZOOM = 0;

export const ZOOM_STEPS: ReadonlyArray<number> = [0.25, 0.5, 1, 1.5, 2, 3, 4];

const SMALLEST_ZOOM = ZOOM_STEPS[0] ?? 1;

const LARGEST_ZOOM = ZOOM_STEPS.at(-1) ?? 1;

export const zoomedBy = (zoom: number, step: number): number => {
  if (step === 0) {
    return FIT_ZOOM;
  }

  if (zoom === FIT_ZOOM) {
    return step > 0 ? 1 : 0.5;
  }

  const current = ZOOM_STEPS.findIndex((value) => value >= zoom);
  const at = current === -1 ? ZOOM_STEPS.length - 1 : current;
  const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, at + step));

  return ZOOM_STEPS[next] ?? 1;
};

export const zoomLabel = (zoom: number): string =>
  zoom === FIT_ZOOM ? "Fit" : `${String(Math.round(zoom * 100))}%`;

export const steppedIndex = (lightbox: Lightbox, step: number): number => {
  const count = lightbox.images.length;

  return count === 0 ? 0 : (lightbox.index + step + count) % count;
};

export const imageKeyOf = (image: LightboxImage): string =>
  LightboxImage.match(image, {
    Transcript: ({ entryId, index }) => `${String(entryId)}:${String(index)}`,
    Remote: ({ url }) => url,
  });

export const annotationTargetOf = (image: LightboxImage): AnnotationTarget =>
  LightboxImage.match(image, {
    Transcript: ({ entryId, index }) =>
      AnnotationTarget.Transcript({ entryId, index }),
    Remote: ({ url }) => AnnotationTarget.Remote({ url }),
  });

export type LightboxKey =
  | { readonly _tag: "Step"; readonly step: number }
  | { readonly _tag: "Zoom"; readonly step: number };

export const lightboxKey = (payload: {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly composing: boolean;
}): LightboxKey | undefined => {
  if (payload.composing || payload.alt) {
    return undefined;
  }

  if (payload.ctrl || payload.meta) {
    if (payload.key === "=" || payload.key === "+") {
      return { _tag: "Zoom", step: 1 };
    }

    if (payload.key === "-") {
      return { _tag: "Zoom", step: -1 };
    }

    return payload.key === "0" ? { _tag: "Zoom", step: 0 } : undefined;
  }

  const plain: Readonly<Record<string, LightboxKey>> = {
    ArrowLeft: { _tag: "Step", step: -1 },
    ArrowRight: { _tag: "Step", step: 1 },
    "+": { _tag: "Zoom", step: 1 },
    "=": { _tag: "Zoom", step: 1 },
    "-": { _tag: "Zoom", step: -1 },
    "0": { _tag: "Zoom", step: 0 },
  };

  return plain[payload.key];
};

export type LightboxGesture =
  | { readonly _tag: "PressedBackdrop" }
  | { readonly _tag: "Wheeled"; readonly step: number };

const backdropClick =
  <E>(queue: Queue.Queue<LightboxGesture, E>) =>
  (event: MouseEvent) => {
    const { target } = event;

    if (
      target instanceof Element &&
      target.closest("[data-slot=lightbox-stage-backdrop]") !== null &&
      target.closest("[data-slot=lightbox-image]") === null
    ) {
      Queue.offerUnsafe(queue, { _tag: "PressedBackdrop" });
    }
  };

const zoomWheel =
  <E>(queue: Queue.Queue<LightboxGesture, E>) =>
  (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) {
      return;
    }

    event.preventDefault();
    Queue.offerUnsafe(queue, {
      _tag: "Wheeled",
      step: event.deltaY < 0 ? 1 : -1,
    });
  };

export const LightboxGestures = Mount.makeStream(
  "LightboxGestures",
  {},
  (node: HTMLElement) =>
    Stream.callback<LightboxGesture>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const click = backdropClick(queue);
          const wheel = zoomWheel(queue);

          node.addEventListener("click", click);
          node.addEventListener("wheel", wheel, { passive: false });

          return () => {
            node.removeEventListener("click", click);
            node.removeEventListener("wheel", wheel);
          };
        }),
        (remove) => Effect.sync(remove)
      )
    )
);

export interface LightboxActions<Msg> {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly onClose: Msg;
  readonly onStep: (step: number) => Msg;
  readonly onZoom: (zoom: number) => Msg;
  readonly onLoaded: Msg;
  readonly onIgnored: Msg;
  readonly canAddToChat: boolean;
}

const IMAGE_CLASS =
  "block select-none data-[zoom=fit]:max-h-[calc(100dvh-9rem)] data-[zoom=fit]:max-w-[calc(100vw-2rem)] data-[zoom=fit]:object-contain data-[zoom=scaled]:max-w-none";

const imageFallback = <Msg>(h: Html.H<Msg>, alt: string) =>
  h.span
    .attrs({ "data-slot": "image-fallback", role: "img", "aria-label": alt })
    .class(
      "image-fallback flex-col items-center justify-center gap-(--space-1) p-(--space-4) text-ink-3",
      TYPE.small
    )
    .children(Icon(h, "Image"), "This image could not be loaded.");

export const imageElement = <Msg>(
  h: Html.H<Msg>,
  image: LightboxImage,
  zoom: number,
  actions: Pick<
    LightboxActions<Msg>,
    "brainId" | "threadId" | "onLoaded" | "onIgnored"
  >
) => {
  const scale = zoom === FIT_ZOOM ? "fit" : "scaled";
  const style = zoom === FIT_ZOOM ? {} : { zoom: String(zoom) };

  return LightboxImage.match(image, {
    Transcript: ({ alt, entryId, index }) =>
      h.span
        .key(`${String(entryId)}:${String(index)}`)
        .class("image-frame contents")
        .children(
          h.img
            .key(`${String(entryId)}:${String(index)}`)
            .attrs({
              alt,
              crossorigin: "anonymous",
              decoding: "async",
              "data-zoom": scale,
            })
            .class(IMAGE_CLASS)
            .style(style)
            .onMount(
              LoadTranscriptImage({
                brainId: actions.brainId,
                threadId: actions.threadId,
                entryId,
                index,
              }).pipe(
                Mount.map((outcome) =>
                  outcome === "loaded" ? actions.onLoaded : actions.onIgnored
                )
              )
            ),
          imageFallback(h, alt)
        ),
    Remote: ({ alt, url }) =>
      h.img
        .key(url)
        .attrs({
          src: url,
          alt,
          crossorigin: "anonymous",
          decoding: "async",
          referrerpolicy: "no-referrer",
          "data-zoom": scale,
        })
        .class(IMAGE_CLASS)
        .style(style),
  });
};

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

const keyMessage =
  <Msg>(lightbox: Lightbox, actions: LightboxActions<Msg>) =>
  (payload: {
    readonly key: string;
    readonly ctrl: boolean;
    readonly meta: boolean;
    readonly alt: boolean;
    readonly composing: boolean;
  }): Msg | undefined => {
    const pressed = lightboxKey(payload);

    if (pressed === undefined) {
      return undefined;
    }

    if (pressed._tag === "Step") {
      return lightbox.images.length < 2
        ? undefined
        : actions.onStep(pressed.step);
    }

    return actions.onZoom(zoomedBy(lightbox.zoom, pressed.step));
  };

export const lightboxView = <Msg>(
  h: Html.H<Msg>,
  lightbox: Lightbox,
  actions: LightboxActions<Msg>
) => {
  const image = lightbox.images[lightbox.index];
  const count = lightbox.images.length;

  if (image === undefined) {
    return null;
  }

  const fitted = lightbox.zoom === FIT_ZOOM;

  return Dialog(h, {
    key: "lightbox",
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

      return portal.attr("data-slot", "image-lightbox-portal").children(
        dialog
          .backdrop(h.div)
          ?.class(
            "fixed inset-0 z-(--layer-popover) bg-scrim backdrop-blur-sm"
          ),
        dialog
          .popup(h.div)
          .attrs({
            "data-slot": "image-lightbox",
            "aria-label": "Image viewer",
          })
          .class("fixed inset-0 z-(--layer-popover) flex flex-col outline-none")
          .on("keydown", keyMessage(lightbox, actions), {
            preventDefault: true,
          })
          .children(
            dialog
              .title(h.h2)
              .class("sr-only")
              .children(
                `Image ${String(lightbox.index + 1)} of ${String(count)}`
              ),
            h.div
              .attr("role", "toolbar")
              .attr("aria-label", "Image controls")
              .class(
                "glass-bar m-3 flex items-center gap-1 self-center rounded-(--radius-medium) px-2 py-1"
              )
              .children(
                controlButton(
                  h,
                  "Previous image",
                  "ChevronLeft",
                  actions.onStep(-1),
                  count < 2
                ),
                h.span
                  .attr("data-slot", "lightbox-counter")
                  .class(
                    "min-w-12 text-center text-ink-2 tabular-nums",
                    TYPE.small
                  )
                  .children(`${String(lightbox.index + 1)} / ${String(count)}`),
                controlButton(
                  h,
                  "Next image",
                  "ChevronRight",
                  actions.onStep(1),
                  count < 2
                ),
                h.span
                  .class("mx-1 h-4 w-px bg-stroke-2")
                  .attr("aria-hidden", "true"),
                controlButton(
                  h,
                  "Zoom out",
                  "ZoomOut",
                  actions.onZoom(zoomedBy(lightbox.zoom, -1)),
                  !fitted && lightbox.zoom <= SMALLEST_ZOOM
                ),
                h.span
                  .attr("data-slot", "lightbox-zoom")
                  .class(
                    "min-w-10 text-center text-ink-2 tabular-nums",
                    TYPE.small
                  )
                  .children(zoomLabel(lightbox.zoom)),
                controlButton(
                  h,
                  "Zoom in",
                  "ZoomIn",
                  actions.onZoom(zoomedBy(lightbox.zoom, 1)),
                  lightbox.zoom >= LARGEST_ZOOM
                ),
                controlButton(
                  h,
                  fitted ? "Actual size" : "Fit to screen",
                  fitted ? "Maximize2" : "Minimize2",
                  actions.onZoom(fitted ? 1 : FIT_ZOOM),
                  false
                ),
                h.span
                  .class("mx-1 h-4 w-px bg-stroke-2")
                  .attr("aria-hidden", "true"),
                dialog
                  .close(h.button)
                  .attrs({
                    type: "button",
                    "aria-label": "Close image viewer",
                    title: "Close image viewer",
                  })
                  .class(
                    classNames(
                      "inline-flex size-8 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-2 hover:text-ink-1",
                      FOCUS_RING
                    )
                  )
                  .children(Icon(h, "X"))
              ),
            h.div
              .attrs({
                "data-slot": "lightbox-stage",
                tabindex: "-1",
              })
              .class("min-h-0 flex-1 overflow-auto overscroll-contain")
              .onMount(
                LightboxGestures().pipe(
                  Mount.map((gesture) =>
                    gesture._tag === "PressedBackdrop"
                      ? actions.onClose
                      : actions.onZoom(zoomedBy(lightbox.zoom, gesture.step))
                  )
                )
              )
              .children(
                h.div
                  .attr("data-slot", "lightbox-stage-backdrop")
                  .class("flex min-h-full w-max min-w-full p-4")
                  .children(
                    h.button
                      .attrs({
                        type: "button",
                        "data-slot": "lightbox-image",
                        "aria-label": fitted
                          ? "Zoom the image to actual size"
                          : "Fit the image to the screen",
                      })
                      .class(
                        classNames(
                          "m-auto shrink-0 rounded-(--radius-medium)",
                          fitted ? "cursor-zoom-in" : "cursor-zoom-out",
                          FOCUS_RING
                        )
                      )
                      .on("click", actions.onZoom(fitted ? 1 : FIT_ZOOM))
                      .children(imageElement(h, image, lightbox.zoom, actions))
                  )
              ),
            Option.match(
              Option.fromNullishOr(image.alt === "" ? undefined : image.alt),
              {
                onNone: () => null,
                onSome: (alt) =>
                  h.p
                    .class("pb-2 text-center text-ink-2", TYPE.small)
                    .children(alt),
              }
            ),
            ImageAnnotationNoDeps(h, {
              key: `annotation:${imageKeyOf(image)}`,
              props: {
                brainId: actions.brainId,
                threadId: actions.threadId,
                target: annotationTargetOf(image),
                name: image.alt,
                canAddToChat: actions.canAddToChat,
              },
            })
          )
      );
    },
  });
};
