import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import {
  AnnotationTarget,
  ImageAnnotationNoDeps,
} from "../src/features/thread/ImageAnnotation.ts";
import {
  FIT_ZOOM,
  imageKeyOf,
  Lightbox,
  LightboxImage,
  LightboxGestures,
  lightboxKey,
  lightboxView,
  steppedIndex,
  zoomedBy,
  zoomLabel,
} from "../src/features/thread/ImageLightbox.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const PIXEL = "data:image/png;base64,AAAA";

const IMAGES = [
  LightboxImage.Remote({ url: `${PIXEL}1`, alt: "North bed" }),
  LightboxImage.Remote({ url: `${PIXEL}2`, alt: "South bed" }),
];

const HostMessage = UiSchema.TaggedEnum({
  Closed: {},
  Stepped: { step: Schema.Finite },
  Zoomed: { zoom: Schema.Finite },
  Ignored: {},
});

type HostMessage = typeof HostMessage.Type;

const LightboxHost = Html.component({
  name: "LightboxHost",
  props: Schema.Struct({ canAddToChat: Schema.Boolean }),
  model: Schema.Struct({ lightbox: Schema.Option(Lightbox) }),
  message: HostMessage,
}).make({
  init: () => ({
    lightbox: Option.some({ images: IMAGES, index: 0, zoom: FIT_ZOOM }),
  }),
  update: {
    Closed: ($) => $.evolve({ lightbox: Option.none() }),
    Stepped: ($, { step }) =>
      $.evolve({
        lightbox: Option.map($.model.lightbox, (shown) => ({
          ...shown,
          index: steppedIndex(shown, step),
          zoom: FIT_ZOOM,
        })),
      }),
    Zoomed: ($, { zoom }) =>
      $.evolve({
        lightbox: Option.map($.model.lightbox, (shown) => ({
          ...shown,
          zoom,
        })),
      }),
    Ignored: ($) => $.model,
  },
  view: (h, model) =>
    h.div.children(
      Option.match(model.lightbox, {
        onNone: () => null,
        onSome: (shown) =>
          lightboxView<HostMessage>(h, shown, {
            brainId: BRAIN_A,
            threadId: THREAD,
            onClose: HostMessage.Closed(),
            onStep: (step) => HostMessage.Stepped({ step }),
            onZoom: (zoom) => HostMessage.Zoomed({ zoom }),
            onLoaded: HostMessage.Ignored(),
            onIgnored: HostMessage.Ignored(),
            canAddToChat: h.props.canAddToChat,
          }),
      })
    ),
});

const key = (name: string, mod = false) => ({
  key: name,
  ctrl: mod,
  meta: false,
  alt: false,
  composing: false,
});

describe("the image lightbox", () => {
  it("steps zoom from fit through fixed sizes", () => {
    expect(zoomedBy(FIT_ZOOM, 1)).toBe(1);
    expect(zoomedBy(FIT_ZOOM, -1)).toBe(0.5);
    expect(zoomedBy(1, 1)).toBe(1.5);
    expect(zoomedBy(2, 0)).toBe(FIT_ZOOM);
  });

  it("holds zoom at its ends and names it", () => {
    expect(zoomedBy(4, 1)).toBe(4);
    expect(zoomedBy(0.25, -1)).toBe(0.25);
    expect(zoomLabel(FIT_ZOOM)).toBe("Fit");
    expect(zoomLabel(1.5)).toBe("150%");
  });

  it("reads arrows, plus, minus and zero as its own keys", () => {
    expect(lightboxKey(key("ArrowRight"))).toStrictEqual({
      _tag: "Step",
      step: 1,
    });
    expect(lightboxKey(key("+"))).toStrictEqual({ _tag: "Zoom", step: 1 });
    expect(lightboxKey(key("-", true))).toStrictEqual({
      _tag: "Zoom",
      step: -1,
    });
    expect(lightboxKey(key("0"))).toStrictEqual({ _tag: "Zoom", step: 0 });
  });

  it("leaves other keys to the page", () => {
    expect(lightboxKey(key("ArrowRight", true))).toBeUndefined();
    expect(lightboxKey(key("w"))).toBeUndefined();
  });

  it("keys a transcript image by its entry and index", () => {
    expect(
      imageKeyOf(
        LightboxImage.Transcript({ entryId: 7, index: 2, alt: "Image 3" })
      )
    ).toBe("7:2");
  });

  it.effect("steps, zooms and closes as a modal dialog", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LightboxHost, { canAddToChat: true });
      const counter = Locator.attr("data-slot", "lightbox-counter");
      const zoom = Locator.attr("data-slot", "lightbox-zoom");

      s.expectMount(LightboxGestures())
        .expect(
          Locator.and(
            HtmlLocator.role("dialog"),
            Locator.attr("aria-modal", "true")
          )
        )
        .toExist()
        .expect(counter)
        .toHaveText("1 / 2")
        .click(HtmlLocator.role("button", { name: "Next image" }))
        .expect(counter)
        .toHaveText("2 / 2")
        .keydown(Locator.attr("data-slot", "image-lightbox"), "+")
        .expect(zoom)
        .toHaveText("100%")
        .click(HtmlLocator.role("button", { name: "Fit to screen" }))
        .expect(zoom)
        .toHaveText("Fit")
        .click(
          HtmlLocator.role("button", { name: "Zoom the image to actual size" })
        )
        .expect(zoom)
        .toHaveText("100%")
        .childEmit(
          Dialog,
          "lightbox",
          DialogEvents.RequestedClose({ reason: "escape-key" })
        )
        .expect(HtmlLocator.role("dialog"))
        .toBeAbsent();
    })
  );

  it.effect(
    "places drawing on the shown image, passing on whether it may be added to the chat",
    () =>
      Effect.gen(function* () {
        const placed = yield* Effect.forEach([true, false], (canAddToChat) =>
          Effect.map(HtmlScene.make(LightboxHost, { canAddToChat }), (s) =>
            Scene.children(
              s.expectMount(LightboxGestures()).view,
              ImageAnnotationNoDeps
            ).map((child) => child.props)
          )
        );

        expect(placed).toStrictEqual(
          [true, false].map((canAddToChat) => [
            {
              brainId: BRAIN_A,
              threadId: THREAD,
              target: AnnotationTarget.Remote({ url: `${PIXEL}1` }),
              name: "North bed",
              canAddToChat,
            },
          ])
        );
      })
  );

  it.effect("zooms on a pinch and closes on a press beside the image", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LightboxHost, { canAddToChat: true });

      s.mounted(LightboxGestures(), { _tag: "Wheeled", step: 1 })
        .expect(Locator.attr("data-slot", "lightbox-zoom"))
        .toHaveText("100%")
        .mounted(LightboxGestures(), { _tag: "PressedBackdrop" })
        .expect(HtmlLocator.role("dialog"))
        .toBeAbsent();
    })
  );
});
