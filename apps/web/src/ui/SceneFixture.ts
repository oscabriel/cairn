import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { Child } from "./Child.ts";

export const Message = UiSchema.TaggedEnum({ Sent: { what: Schema.String } });

export type Message = typeof Message.Type;

export const Model = Schema.Struct({
  sent: Schema.Array(Schema.String),
});

export type Model = typeof Model.Type;

export const sent = (what: string): Message => Message.Sent({ what });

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

export const sentLocator = Locator.testId("sent");
