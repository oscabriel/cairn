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

export const SettingsPageComponent = SettingsPageNoDeps.pipe(
  Component.provide(settingsCommandLayers)
);
