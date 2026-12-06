// The views a cold load never draws, fetched as chunks (W-8, ADR 0021): the warm-up waits for the
// interactive mark and a second more before it fetches them, every chunk it names loads, and the
// app draws the settings and usage pages once their chunks are in. `Budget.test.ts` judges that
// they are chunks.

import { assert, describe, it, layer } from "@effect/vitest";
import { Effect, Fiber, Layer, Option } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component, Router } from "effect/ui";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CairnConnection } from "../connection/Connection.ts";
import { INTERACTIVE_MARK } from "../load/LoadMark.ts";
import { AppRoute } from "../Route.ts";
import { emptySnapshot } from "../TestFixtures.ts";
import { AppComponent } from "../View.ts";
import { preloadChunks, WARM_DELAY, WarmChunks } from "./Chunks.ts";

describe("the warm-up", () => {
  it.effect(
    "waits for the interactive mark, then a second more, before it fetches the chunks",
    () =>
      Effect.gen(function* () {
        performance.clearMarks(INTERACTIVE_MARK);

        const fiber = yield* Effect.forkChild(WarmChunks.make().effect);

        // No mark yet: however long it waits, it fetches nothing.
        yield* TestClock.adjust("10 seconds");
        assert.isUndefined(fiber.pollUnsafe());

        performance.mark(INTERACTIVE_MARK);

        // It sees the mark at its next look, then waits the delay.
        yield* TestClock.adjust("100 millis");
        assert.isUndefined(fiber.pollUnsafe());

        yield* TestClock.adjust(WARM_DELAY);

        const answer = yield* Fiber.join(fiber);

        assert.strictEqual(answer, Component.noop);

        performance.clearMarks(INTERACTIVE_MARK);
      })
  );

  it.effect("loads every chunk it names", () => Effect.promise(preloadChunks));
});

/** The whole app's Layers on `url`, offline, over an empty store. */
const appAt = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    KeyValueStore.layerMemory,
    CairnConnection.layerDisconnected
  ).pipe(Layer.provideMerge(TestHost.layer()));

const props = Effect.map(Router.props(AppRoute), ({ route }) => ({
  route,
  flags: {
    boot: Option.some({ shell: emptySnapshot }),
    outbox: [],
    outboxRead: Option.none(),
    outboxUnread: false,
  },
}));

layer(appAt(AppRoute.Usage.href()), { buildPerTest: true })(
  "the usage page",
  (test) => {
    test.effect("is drawn once its chunk is in", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppComponent, props);

        yield* play.expect(Locator.testId("usage-spend")).toExist();
      })
    );
  }
);

layer(appAt(AppRoute.Settings.href()), { buildPerTest: true })(
  "the settings page",
  (test) => {
    test.effect("is drawn once its chunk is in", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppComponent, props);

        yield* play.expect(Locator.testId("settings-page")).toExist();
      })
    );
  }
);
