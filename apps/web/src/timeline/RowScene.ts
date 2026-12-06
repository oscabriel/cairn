// A stand-in component for the transcript's scene tests: rows (or a message's markdown) drawn
// alone, as the transcript draws them, whose clicks reach an `update` that lists each message's
// tag in `data-testid="sent"`, so an `HtmlScene` checks what a row sent through the view. It
// remembers the copy a click asked for, so a copy button shows its check. Imported by tests only.

import { Option, Schema } from "effect";
import { Html } from "effect/ui/html";

import type { Child } from "../ui/Child.ts";
import { Message } from "./Message.ts";

/** The tags sent so far, in order, and the copy key the last copy click named. */
export const RowSceneModel = Schema.Struct({
  sent: Schema.Array(Schema.String),
  copied: Schema.Option(Schema.String),
});

export type RowSceneModel = typeof RowSceneModel.Type;

/** What a row scene draws: rows from `h` and the copy key a copy click set. */
export type Draw = (
  h: Html.H<Message>,
  copied: Option.Option<string>
) => Child<Message>;

const tagOf = (message: Message): string => message._tag;

/**
 * A component drawing `draw`'s rows and an `<output>` of what they sent: each message's tag, or
 * what `label` makes of it.
 */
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
