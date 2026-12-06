// A stand-in component for the primitives' scene tests: a primitive drawn alone, whose clicks and
// typing send `Sent` messages that the page then lists in `data-testid="sent"`, so an `HtmlScene`
// can check what a primitive sent through the view, as the user would see it. Imported by tests only.

import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { Child } from "./Child.ts";

/** What a primitive under test sends: a word naming the action. */
export const Message = UiSchema.TaggedEnum({ Sent: { what: Schema.String } });

/** What a primitive under test sends. */
export type Message = typeof Message.Type;

/** The words sent so far, in order. */
export const Model = Schema.Struct({
  sent: Schema.Array(Schema.String),
});

export type Model = typeof Model.Type;

/** The message a primitive under test sends for `what`. */
export const sent = (what: string): Message => Message.Sent({ what });

/** Builds a test `Html.component` drawing `draw`'s primitives and an `<output>` of sent words. */
export const componentOf = <R = never>(
  draw: (h: Html.H<Message>) => ReadonlyArray<Child<Message, R>>
) =>
  Html.component({
    name: "PrimitiveSceneFixture",
    model: Model,
    message: Message,
  }).make({
    init: () => ({ sent: [] }),
    update: {
      Sent: ($, { what }) => $.evolve({ sent: (items) => [...items, what] }),
    },
    view: (h, model) =>
      h.div.children(
        ...draw(h),
        h.output.attr("data-testid", "sent").children(model.sent.join(","))
      ),
  });

/** Runs an `HtmlScene` test synchronously against `draw`'s primitives. */
export const runScene = (
  draw: (h: Html.H<Message>) => ReadonlyArray<Child<Message>>,
  steps: (scene: HtmlScene.Steps<ReturnType<typeof componentOf<never>>>) => void
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(componentOf(draw), {});

        steps(scene);
      })
    )
  );
};

/** Locator for the `<output data-testid="sent">` element. */
export const sentLocator = Locator.testId("sent");
