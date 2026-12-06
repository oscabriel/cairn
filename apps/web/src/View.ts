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

export const appCommandLayers = Layer.mergeAll(
  rootCommandLayers,
  ownerCommandLayers,
  pushCommandLayers,
  attachmentsCommandLayers,
  requestCardCommandLayers
);

export const AppComponent = AppNoDeps.pipe(Component.provide(appCommandLayers));
