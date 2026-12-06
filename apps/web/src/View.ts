// The root component: the route, the connection, the shell and the outbox (`Update.ts`), and around
// the app the headless owners that live for the page's whole life: this device's settings, push and
// the attachments every draft's tray holds. The frame (`Frame.ts`) sits inside them, so the
// components it binds read them, and what it reports comes back as the root's own Messages.
//
// The root's Commands, and the owners' and the request card's, which take no `Component.provide`
// of their own, are provided here (`AppComponent`) over the connection, this device's store and the
// Router, which the page's host provides (`main.ts`); `AppNoDeps` leaves them to a test.

import { Layer } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AttachmentsComponent } from "./attachments/Attachments.ts";
import { attachmentsCommandLayers } from "./attachments/Command.ts";
import { requestCardCommandLayers } from "./card/Command.ts";
import { rootCommandLayers } from "./Command.ts";
import { FrameComponent, ownerContextOf, pushPropsOf } from "./Frame.ts";
import { Message } from "./Message.ts";
import { AppProps, Model } from "./Model.ts";
import { pushCommandLayers } from "./push/Command.ts";
import { PushComponent } from "./push/Push.ts";
import { ownerCommandLayers } from "./settings/Command.ts";
import { SettingsComponent } from "./settings/Settings.ts";
import { subscriptions } from "./Subscription.ts";
import { init, update } from "./Update.ts";
import type { Step } from "./Update.ts";

/** The root with its Commands still to provide: tests fake them. */
export const AppNoDeps = Html.component({
  name: "App",
  props: AppProps,
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) => {
    const step: Step = init($.props);

    return $.set(step.model).run(...step.commands);
  },
  update: ($, message) => {
    const step = update($.model, message);

    return $.set(step.model).run(...step.commands);
  },
  subscriptions: ($) => subscriptions($.model),
  view: (h, model) =>
    SettingsComponent(h, {
      props: ownerContextOf(model),
      view: () =>
        PushComponent(h, {
          props: pushPropsOf(model),
          onEmit: (event) => Message.GotPushEvent({ event }),
          view: () =>
            AttachmentsComponent(h, {
              props: { draftKey: model.composerDraftKey },
              onEmit: (event) => Message.GotAttachmentsEvent({ event }),
              view: () =>
                FrameComponent(h, {
                  props: model,
                  onEmit: (event) => event,
                }),
            }),
        }),
    }),
});

/** Every Command Layer the root provides: its own, the owners' and the request card's. */
export const appCommandLayers = Layer.mergeAll(
  rootCommandLayers,
  ownerCommandLayers,
  pushCommandLayers,
  attachmentsCommandLayers,
  requestCardCommandLayers
);

/**
 * The app: its Commands over the connection (`CairnConnection`), this device's store
 * (`KeyValueStore`) and the Router, which the host provides.
 */
export const AppComponent = AppNoDeps.pipe(Component.provide(appCommandLayers));
