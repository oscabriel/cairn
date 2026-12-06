import { Html } from "effect/ui/html";

import { OwnerMessage } from "./Message.ts";
import { OwnerContext, OwnerModel } from "./Model.ts";
import { ownerSubscriptions } from "./Subscription.ts";
import { initOwner, updateOwner } from "./Update.ts";

export const SettingsComponent = Html.component({
  name: "Settings",
  props: OwnerContext,
  model: OwnerModel,
  message: OwnerMessage,
  shares: {
    value: ({ model }) => model,
    receives: [
      "ToggledClientSetting",
      "SelectedClientSetting",
      "DismissedNotice",
    ],
  },
}).make({
  init: ($) => {
    const next = initOwner();

    return $.set(next.model).run(...next.commands);
  },
  update: ($, message) => {
    const next = updateOwner($.model, message);

    return $.set(next.model).run(...next.commands);
  },
  subscriptions: ($) => ownerSubscriptions($.model, $.props),
});
