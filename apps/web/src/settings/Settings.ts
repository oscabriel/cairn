// The settings component: a headless owner the root places around the app for the page's whole
// life, since this device's settings apply on every page and the composer's meter reads the plan
// windows everywhere. Its props are the root's context (`OwnerContext`); it draws nothing of its
// own. It shares its whole Model, which the settings page (`Page.ts`, deferred) and the composer
// read, and takes the page's client-setting changes and notice dismissals as sends. A headless
// owner takes no `Component.provide`, so whoever places it provides `ownerCommandLayers`
// (`Command.ts`) above it, with `KeyValueStore` and `CairnConnection`.

import { Html } from "effect/ui/html";

import { OwnerMessage } from "./Message.ts";
import { OwnerContext, OwnerModel } from "./Model.ts";
import { ownerSubscriptions } from "./Subscription.ts";
import { initOwner, updateOwner } from "./Update.ts";

/** The settings component: requires its Commands, `KeyValueStore` and `CairnConnection` above it. */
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
