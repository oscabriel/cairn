import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { diffCommandLayers } from "../../diff/Command.ts";
import { ThreadPageEvents, ThreadPageMessage } from "./Message.ts";
import { ThreadPageModel, ThreadPageProps } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, inform, update } from "./Update.ts";
import { threadPageView } from "./View.ts";

export const ThreadPageNoDeps = Html.component({
  name: "ThreadPage",
  props: ThreadPageProps,
  model: ThreadPageModel,
  message: ThreadPageMessage,
  events: ThreadPageEvents,
  restore: false,
}).make({
  init: ($) => {
    const step = init($.props);

    return $.set(step.model)
      .run(...step.commands)
      .emit(...step.events);
  },
  update: ($, message) => {
    const step = update($.model, message, $.props);

    return $.set(step.model)
      .run(...step.commands)
      .emit(...step.events);
  },
  subscriptions: ({ model, props }) => subscriptions(model, props),
  view: (h, model) => threadPageView(h, inform(model, h.props), h.props),
});

export const ThreadPageComponent = ThreadPageNoDeps.pipe(
  Component.provide(diffCommandLayers)
);
