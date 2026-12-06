// The thread page as an `effect/ui` component. Its props are what the root knows of the routed
// thread (`ThreadPageProps`); its Model the stream's state, the client's copy of the thread's view
// and the diff panel's opening (`Model.ts`); its Events a Retry to queue and, whenever the shown
// thread, its view or the panel's openness changes, `ChangedThreadState`, so the root can feed the
// shell, the composer, the request card and the chat header without holding the page's Model.
//
// The transcript and the diff panel are components of their own. The transcript provides its own
// Command Layers; the diff panel's module is loaded lazily and provides none, so its `FetchDiff` is
// provided here, and `ThreadPageComponent` needs only `CairnConnection`. Nothing here is worth
// restoring on Back (a new subscription brings a fresh snapshot), so `restore` is off.

import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { diffCommandLayers } from "../../diff/Command.ts";
import { ThreadPageEvents, ThreadPageMessage } from "./Message.ts";
import { ThreadPageModel, ThreadPageProps } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, inform, update } from "./Update.ts";
import { threadPageView } from "./View.ts";

/** The thread page with the diff panel's `FetchDiff` still required; tests provide a fake. */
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

/** The thread page, mounted by the root with `ThreadPageProps`; it requires `CairnConnection`. */
export const ThreadPageComponent = ThreadPageNoDeps.pipe(
  Component.provide(diffCommandLayers)
);
