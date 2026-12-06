// Scene tests for the connection mark: its word and its waiting tone while the socket is not live,
// and, while live, a visually hidden mark the judges can still wait on, its state read from
// `data-state` as `judges/reconnect.ts` and the durability page read it. The shell draws it in the
// chat header on every page that has one.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ConnectionState } from "../connection/Reconnect.ts";
import { AppRoute } from "../Route.ts";
import { connectionMark, connectionWord, LIVE_WORD } from "./ConnectionMark.ts";
import { ShellNoDeps } from "./Layout.ts";
import type { ShellProps } from "./Layout.ts";
import { SHELL } from "./ShellFixtures.ts";
import { runDrawn, settleStart } from "./ShellTestKit.ts";

const mark = Locator.testId("connection-state");

const busy = Locator.attr("data-glyph", "busy");

const hidden = Locator.and(mark, Locator.className("sr-only"));

describe("the connection mark", () => {
  it.each([
    [ConnectionState.Connecting({ attempt: 0 }), "Connecting"],
    [ConnectionState.Backoff({ attempt: 2 }), "Reconnecting"],
    [ConnectionState.Connecting({ attempt: 2 }), "Reconnecting"],
    [ConnectionState.Syncing({ attempt: 0 }), "Catching up"],
  ] as const)("shows %j as %s, in the waiting tone", (state, word) => {
    runDrawn(
      (h) => [connectionMark(h, { epoch: 1, state })],
      (scene) => {
        scene
          .expect(mark)
          .toHaveAttribute("data-state", state._tag)
          .expect(mark)
          .toHaveAttribute("role", "status")
          .expect(mark)
          .toHaveText(word)
          .expect(hidden)
          .toBeAbsent()
          .expect(busy)
          .toExist();

        assert.lengthOf(scene.pending, 0);
      }
    );
    assert.deepStrictEqual(connectionWord(state), Option.some(word));
  });

  it("stays in the document, visually hidden, while live", () => {
    runDrawn(
      (h) => [connectionMark(h, { epoch: 1, state: ConnectionState.Live() })],
      (scene) => {
        scene
          .expect(mark)
          .toHaveAttribute("data-state", "Live")
          .expect(hidden)
          .toExist()
          .expect(mark)
          .toHaveText(LIVE_WORD)
          .expect(busy)
          .toBeAbsent();

        assert.lengthOf(scene.pending, 0);
      }
    );
    assert.deepStrictEqual(
      connectionWord(ConnectionState.Live()),
      Option.none()
    );
  });
});

/** The shell on `route`, its connection in `state`. */
const shellOn = (route: AppRoute, state: ConnectionState): ShellProps => ({
  shell: Option.some(SHELL),
  route,
  hasClient: true,
  isLive: Predicate.isTagged(state, "Live"),
  defaults: Option.none(),
  draftProjectId: Option.none(),
  connection: { epoch: 1, state },
  holdThread: Option.none(),
  openThread: Option.none(),
  requests: [],
});

const headerMark = Locator.inside(Locator.attr("data-chat-header"), mark);

describe("the shell's connection mark", () => {
  it.each([AppRoute.Hero(), AppRoute.Settings(), AppRoute.Usage()])(
    "is in the chat header on %j, live or not",
    (route) => {
      Effect.runSync(
        Effect.scoped(
          Effect.gen(function* () {
            const live = yield* HtmlScene.make(
              ShellNoDeps,
              shellOn(route, ConnectionState.Live())
            );

            settleStart(live)
              .expect(headerMark)
              .toHaveAttribute("data-state", "Live");

            assert.lengthOf(live.pending, 0);

            const backingOff = yield* HtmlScene.make(
              ShellNoDeps,
              shellOn(route, ConnectionState.Backoff({ attempt: 2 }))
            );

            settleStart(backingOff)
              .expect(headerMark)
              .toHaveText("Reconnecting");

            assert.lengthOf(backingOff.pending, 0);
          })
        )
      );
    }
  );
});
