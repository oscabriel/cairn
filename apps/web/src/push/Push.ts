import { Html } from "effect/ui/html";

import { Events, Message } from "./Message.ts";
import { Model, PushContext } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, update } from "./Update.ts";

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
