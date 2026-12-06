import { Option, Schema } from "effect";
import { Html } from "effect/ui/html";

import type { Child } from "../ui/Child.ts";
import { Message } from "./Message.ts";

export const RowSceneModel = Schema.Struct({
  sent: Schema.Array(Schema.String),
  copied: Schema.Option(Schema.String),
});

export type RowSceneModel = typeof RowSceneModel.Type;

export type Draw = (
  h: Html.H<Message>,
  copied: Option.Option<string>
) => Child<Message>;

const tagOf = (message: Message): string => message._tag;

export const rowScene = (
  draw: Draw,
  label: (message: Message) => string = tagOf
) =>
  Html.component({
    name: "RowScene",
    model: RowSceneModel,
    message: Message,
  }).make({
    init: () => ({ sent: [], copied: Option.none() }),
    update: ($, message) =>
      $.evolve({
        sent: (sent) => [...sent, label(message)],
        copied: (copied) =>
          Message.guards.ClickedCopy(message)
            ? Option.some(message.rowId)
            : copied,
      }),
    view: (h, model) =>
      h.div.children(
        draw(h, model.copied),
        h.output.attr("data-testid", "sent").children(model.sent.join(","))
      ),
  });
