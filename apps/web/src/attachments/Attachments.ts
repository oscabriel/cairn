// The attachments component: a headless owner the composer places around its card for the page's
// whole life, since uploads keep running when the user moves to another draft and every draft's
// tray lives in one Model. Its props are the open draft (`AttachmentsContext`); it draws nothing of
// its own. It shares its whole Model, which the tray (`AttachmentTray`, `View.ts`) and the composer
// read (`readyIds`, `mustWait`, `hasAttachments`, `noticeFor`), and takes the composer's files and
// sends, and the tray's clicks, as sends. It tells the composer what changed with its events
// (`Attached`, `Detached`, `ReadyToSend`). A headless owner takes no `Component.provide`, so
// whoever places it provides `attachmentsCommandLayers` (`Command.ts`) above it, with
// `CairnConnection` and `KeyValueStore`.

import { Html } from "effect/ui/html";

import { Events, Message } from "./Message.ts";
import { AttachmentsContext, Model } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, update } from "./Update.ts";

/** The attachments component: requires its Commands, `CairnConnection` and `KeyValueStore` above it. */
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
