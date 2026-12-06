// The push component: a headless owner the root places around the app for the page's whole life,
// since presence reports, the app badge, the load's re-check of the subscription and the service
// worker's open requests run on every page. Its props are the root's context (`PushContext`); it
// draws nothing of its own, and its `view` closure is the root's content. It shares what the
// settings page's switch shows (`PushToggle`, in the deferred `View.ts`) and takes the switch's
// flips as `ToggledNotifications` sends. A tapped notification reaches the root as the
// `RequestedNavigate` event. A headless owner takes no `Component.provide`, so whoever places it
// provides `pushCommandLayers` (`Command.ts`) above it, with `CairnConnection`.

import { Html } from "effect/ui/html";

import { Events, Message } from "./Message.ts";
import { Model, PushContext } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, update } from "./Update.ts";

/** The push component: requires `EnablePush`, `DisablePush` and `CairnConnection` above it. */
export const PushComponent = Html.component({
  name: "Push",
  props: PushContext,
  model: Model,
  message: Message,
  events: Events,
  shares: {
    value: ({ model }) => ({
      support: model.support,
      permission: model.permission,
      status: model.status,
    }),
    receives: ["ToggledNotifications"],
  },
}).make({
  init: ($) => {
    const next = init();

    return $.set(next.model)
      .run(...next.commands)
      .emit(...next.events);
  },
  update: ($, message) => {
    const next = update($.model, $.props, message);

    return $.set(next.model)
      .run(...next.commands)
      .emit(...next.events);
  },
  subscriptions: ($) => subscriptions($.model, $.props),
});
