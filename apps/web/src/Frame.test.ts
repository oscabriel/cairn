// Tests for the app's frame, mounted whole on `TestHost`: it draws the regions a page needs, once,
// inside the wrapper the judges read (`#root`, the sidebar wrapper and inset slots, the sidebar
// state), marked `data-ui="next"`, and places one composer.

import { ThreadId } from "@cairn/protocol/Ids";
import type { ShellSnapshot } from "@cairn/protocol/Shell";
import { assert, layer } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Router } from "effect/ui";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { project } from "./composer/ComposerFixtures.ts";
import { CairnConnection } from "./connection/Connection.ts";
import { hooksOf } from "./Hooks.ts";
import { READY_SELECTOR } from "./load/LoadMark.ts";
import { AppRoute } from "./Route.ts";
import { emptySnapshot } from "./TestFixtures.ts";
import { AppComponent } from "./View.ts";

const THREAD_ID = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a8057");

/** The whole app's Layers on `url`, offline, over an empty store. */
const appAt = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    KeyValueStore.layerMemory,
    CairnConnection.layerDisconnected
  ).pipe(Layer.provideMerge(TestHost.layer()));

/** The root's props on the Router's route, with a boot shell holding `projects`. */
const propsWith = (projects: ShellSnapshot["projects"]) =>
  Effect.map(Router.props(AppRoute), ({ route }) => ({
    route,
    flags: {
      boot: Option.some({ shell: { ...emptySnapshot, projects } }),
      outbox: [],
      outboxRead: Option.none(),
      outboxUnread: false,
    },
  }));

const props = propsWith([]);

/** A class list holding `name` among its classes. */
const hasClass = (name: string): RegExp =>
  new RegExp(
    `(?:^|\\s)${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:\\s|$)`,
    "u"
  );

layer(appAt(AppRoute.Settings.href()), { buildPerTest: true })(
  "the frame on the settings page",
  (it) => {
    it.effect(
      "draws the page inside the judged wrapper, marked next, with the shell",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(AppComponent, props);

          yield* play.expect(Locator.testId("settings-page")).toExist();
          yield* play.expect(Locator.testId("shell-rail")).toExist();
          yield* play
            .expect(Locator.attr("data-ui", "next"))
            .toHaveAttribute("data-route", "Settings");
          yield* play
            .expect(Locator.attr("id", "root"))
            .toHaveAttribute("data-sidebar-state", "expanded");
          // The settings page draws no composer, and the frame places none for it.
          yield* play.expect(Locator.testId("composer-editor")).toBeAbsent();

          const hooks = hooksOf(play.root.container);

          for (const hook of [
            "data-sidebar-state",
            "data-slot=sidebar-inset",
            "data-slot=sidebar-wrapper",
            "data-testid=settings-page",
            "data-ui",
          ]) {
            assert.include(hooks, hook);
          }

          // The load mark waits for one of these, so a frame without them never reports a load.
          const ready = [
            ...READY_SELECTOR.matchAll(/data-testid="(?<id>[^"]+)"/gu),
          ].map((match) => `data-testid=${match.groups?.id ?? ""}`);

          assert.isTrue(ready.some((hook) => hooks.includes(hook)));
        })
    );
  }
);

layer(appAt(AppRoute.Thread.href({ params: { threadId: THREAD_ID } })), {
  buildPerTest: true,
})("the frame on a thread", (it) => {
  it.effect(
    "draws the thread's transcript under the header, one composer docked, no diff toggle",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppComponent, props);

        yield* play.expect(Locator.testId("next-chat-header")).toExist();
        yield* play.expect(Locator.testId("thread-page")).toExist();
        yield* play.expect(Locator.testId("composer-editor")).toHaveCount(1);
        yield* play
          .expect(Locator.testId("composer-send"))
          .toHaveAttribute("class", hasClass("bg-accent-fill"));
        // The diff panel is off until it is fixed (diff/Panel.ts), so the header has no toggle.
        yield* play.expect(Locator.testId("diff-toggle")).toBeAbsent();

        assert.include(hooksOf(play.root.container), "data-chat-column");
      })
  );
});

layer(appAt(AppRoute.Hero.href()), { buildPerTest: true })(
  "the frame on the hero",
  (it) => {
    it.effect(
      "places one composer, on the page, once the hero has its draft",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(AppComponent, propsWith([project]));

          yield* play.expect(Locator.testId("composer-editor")).toHaveCount(1);
          yield* play.expect(Locator.testId("hero-headline")).toExist();
          // The hero mints its new draft and moves to the draft's URL.
          yield* play
            .expect(Locator.attr("data-ui", "next"))
            .toHaveAttribute("data-route", "Draft");
        })
    );
  }
);
