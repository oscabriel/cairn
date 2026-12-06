// The settings page as the frame places it (plan look track L7): the settings page's own Model
// (the brain's sections) drawn with the view (`View.ts`), with this device's settings and the plan
// windows read from the settings component above it (`Settings.ts`), and the push toggle
// (`push/View.ts`) in its notifications section. This module is the `settings` chunk, loaded when
// the route first needs it, so import it only through the chunk: a static import pulls the
// settings view back into the entry. Its props are the root's context (`SettingsContext`); a
// changed context reaches the page's update through its one subscription.

import { Option } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { PushToggle } from "../push/View.ts";
import { settingsCommandLayers } from "./Command.ts";
import { Message } from "./Message.ts";
import { initial, Model, SettingsContext } from "./Model.ts";
import { SettingsComponent } from "./Settings.ts";
import { pageSubscriptions } from "./Subscription.ts";
import { inform, update } from "./Update.ts";
import { view, viewModelOf } from "./View.ts";

/** The settings page, before its Commands are provided (for tests that answer them by hand). */
export const SettingsPageNoDeps = Html.component({
  name: "SettingsPage",
  props: SettingsContext,
  model: Model,
  message: Message,
  reads: { settings: SettingsComponent },
}).make({
  init: ($) => {
    const next = inform(initial, $.props);

    return $.set(next.model).run(...next.commands);
  },
  update: ($, message) => {
    const next = update($.model, $.props, message);

    const step = $.set(next.model).run(...next.commands);

    return Option.match(next.send, {
      onNone: () => step,
      onSome: (sent) => step.send(SettingsComponent, sent),
    });
  },
  subscriptions: ($) => pageSubscriptions($.props),
  view: (h, model) =>
    view(h, viewModelOf(model, h.reads.settings, h.props), {
      notifications: PushToggle(h, {}),
      isMac: h.props.isMac,
    }),
});

/** The settings page: requires `CairnConnection` and the settings and push components above it. */
export const SettingsPageComponent = SettingsPageNoDeps.pipe(
  Component.provide(settingsCommandLayers)
);
