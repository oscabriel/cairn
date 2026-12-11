import { describe, it, assert } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import type { Locator } from "effect/ui/testing";

import { App, AppMessage } from "../src/App.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  AttentionClearedNoDeps,
  ShowAttention,
} from "../src/features/shell/PageSignals.ts";
import { ConnectBrains } from "../src/queries/BrainCommands.ts";
import { LoadClient } from "../src/queries/ClientCommands.ts";
import { BRAIN_A } from "./Fixtures.ts";

const ATTENTION_CLEARED = "attention-cleared";

const placedChildKeys = (node: Locator.Node): ReadonlyArray<string> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [node.key]
    : []),
  ...(node.children ?? []).flatMap(placedChildKeys),
];

const statusOf = (state: "offline" | "live", mount: number) => ({
  brainId: BRAIN_A,
  name: "Attic",
  url: "https://attic.example",
  state,
  problem: Option.none(),
  mount,
});

const startAt = (path: string, pairedBrains: number) => ({
  path,
  activeBrainId: pairedBrains > 0 ? Option.some(BRAIN_A) : Option.none(),
  pairedBrains,
  pageAddress: Option.none(),
  settings: DEFAULT_SETTINGS,
});

describe("leaving the shell", () => {
  it.effect("puts the plain favicon back and clears the app badge", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AttentionClearedNoDeps, {});

      s.expectExact(ShowAttention.make({ count: 0 })).resolve(
        ShowAttention,
        Component.noop
      );
    })
  );

  it.effect("clears the attention on every screen without the shell", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(
        LoadClient,
        startAt(formatRoute(Route.BrainHome({ brainId: BRAIN_A })), 1)
      )
        .resolve(ConnectBrains, Component.noop)
        .subscription(
          "connections",
          AppMessage.ChangedConnections({ brains: [statusOf("offline", 0)] })
        );

      assert.include(placedChildKeys(s.root), ATTENTION_CLEARED);

      s.subscription(
        "connections",
        AppMessage.ChangedConnections({ brains: [statusOf("live", 1)] })
      );

      assert.notInclude(placedChildKeys(s.root), ATTENTION_CLEARED);
      assert.include(placedChildKeys(s.root), `${BRAIN_A}:1`);
    })
  );

  it.effect("clears the attention while the device has no brain", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(
        LoadClient,
        startAt(formatRoute(Route.Onboarding()), 0)
      ).resolve(ConnectBrains, Component.noop);

      assert.include(placedChildKeys(s.root), ATTENTION_CLEARED);
    })
  );
});
