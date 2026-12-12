import { describe, it } from "@effect/vitest";
import { Duration, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { DelayedStatus } from "../src/kit/DelayedStatus.ts";

const HostMessage = UiSchema.TaggedEnum({
  Started: { status: Schema.String },
  Finished: {},
});

const Host = Html.component({
  name: "DelayedStatusHost",
  model: Schema.Struct({ status: Schema.Option(Schema.String) }),
  message: HostMessage,
}).make({
  init: () => ({ status: Option.none() }),
  update: {
    Started: ($, { status }) => $.set({ status: Option.some(status) }),
    Finished: ($) => $.set({ status: Option.none() }),
  },
  view: (h, model) =>
    h.div.children(
      h.button
        .on("click", HostMessage.Started({ status: "loading" }))
        .children("Load"),
      h.button
        .on("click", HostMessage.Started({ status: "saving" }))
        .children("Save"),
      h.button.on("click", HostMessage.Finished()).children("Finish"),
      DelayedStatus(h, {
        key: "status",
        props: { status: model.status },
        view: ({ shown }) =>
          h.div.children(
            Option.match(shown, {
              onNone: () => [],
              onSome: (status) =>
                h.p.attr("data-slot", "status").children(status),
            })
          ),
      })
    ),
});

const status = Locator.attr("data-slot", "status");

const button = (name: string) => HtmlLocator.role("button", { name });

const at = (millis: number) => TestClock.adjust(Duration.millis(millis));

const playHost = () => HtmlPlay.make(Host, {});

type HostPlay = Effect.Success<ReturnType<typeof playHost>>;

const played = <E>(
  body: (play: HostPlay) => Effect.Effect<void, E, TestHost.TestHost>
) =>
  Effect.gen(function* () {
    const play = yield* playHost();

    yield* body(play);
  }).pipe(Effect.scoped, Effect.provide(TestHost.layer()));

describe("a delayed status", () => {
  it.effect("never shows for a load that ends within 200 ms", () =>
    played((play) =>
      Effect.gen(function* () {
        yield* play.click(button("Load"));
        yield* at(199);
        yield* play.expect(status).toBeAbsent();
        yield* at(1);
        yield* play.click(button("Finish"));
        yield* at(1000);
        yield* play.expect(status).toBeAbsent();
      })
    )
  );

  it.effect("shows a 900 ms load from 400 ms until it ends", () =>
    played((play) =>
      Effect.gen(function* () {
        yield* play.click(button("Load"));
        yield* at(399);
        yield* play.expect(status).toBeAbsent();
        yield* at(1);
        yield* play.expect(status).toHaveText("loading");
        yield* at(499);
        yield* play.expect(status).toHaveText("loading");
        yield* at(1);
        yield* play.click(button("Finish"));
        yield* play.expect(status).toBeAbsent();
      })
    )
  );

  it.effect("holds a 450 ms load on screen until 800 ms", () =>
    played((play) =>
      Effect.gen(function* () {
        yield* play.click(button("Load"));
        yield* at(400);
        yield* play.expect(status).toHaveText("loading");
        yield* at(50);
        yield* play.click(button("Finish"));
        yield* at(349);
        yield* play.expect(status).toHaveText("loading");
        yield* at(1);
        yield* play.expect(status).toBeAbsent();
      })
    )
  );

  it.effect("waits again after it was released", () =>
    played((play) =>
      Effect.gen(function* () {
        yield* play.click(button("Load"));
        yield* at(900);
        yield* play.click(button("Finish"));
        yield* play.expect(status).toBeAbsent();
        yield* play.click(button("Load"));
        yield* at(399);
        yield* play.expect(status).toBeAbsent();
        yield* at(1);
        yield* play.expect(status).toHaveText("loading");
      })
    )
  );

  it.effect("holds the newest status it showed", () =>
    played((play) =>
      Effect.gen(function* () {
        yield* play.click(button("Load"));
        yield* at(600);
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("saving");
        yield* play.click(button("Finish"));
        yield* at(399);
        yield* play.expect(status).toHaveText("saving");
        yield* at(1);
        yield* play.expect(status).toBeAbsent();
      })
    )
  );
});
