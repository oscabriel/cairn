import { Html } from "effect/ui/html";

import { Events, Message } from "./Message.ts";
import { AttachmentsContext, Model } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, update } from "./Update.ts";

export const AttachmentsComponent = Html.component({
  name: "Attachments",
  props: AttachmentsContext,
  model: Model,
  message: Message,
  events: Events,
  shares: {
    value: ({ model }) => model,
    receives: [
      "PastedFiles",
      "PastedText",
      "DroppedFiles",
      "PickedFiles",
      "ClickedRemove",
      "ClickedRetry",
      "ClickedDismissNotice",
      "RequestedSend",
      "RestoredAttachments",
      "LetGoSend",
      "SentDraft",
    ],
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
  subscriptions: () => subscriptions,
});
