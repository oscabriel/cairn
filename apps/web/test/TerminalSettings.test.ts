import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  DEFAULT_SETTINGS,
  MAX_TERMINAL_FONT_SIZE,
} from "../src/domain/ClientSettings.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import { BRAIN_A } from "./Fixtures.ts";

const openSettings = (terminalFontSize: number) =>
  Effect.map(
    HtmlScene.make(SettingsPageNoDeps, {
      brainId: BRAIN_A,
      brainUrl: "https://attic.example",
      brainName: "Attic",
      clientSettings: { ...DEFAULT_SETTINGS, terminalFontSize },
    }),
    (s) => s.keepPending("settings").keepPending("executor")
  );

const button = (name: string) => HtmlLocator.role("button", { name });

const savedPatch = (s: {
  readonly pending: ReadonlyArray<{
    readonly command: { readonly args: unknown };
  }>;
}) => s.pending.at(-1)?.command.args;

describe("the terminal font settings", () => {
  it.effect("steps the terminal text size and stops at the largest", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(13);

      s.expect(Locator.attr("data-slot", "terminal-font-size"))
        .toHaveText("13px")
        .click(button("Larger terminal text"))
        .expectExact(SaveClientSettings);

      const larger = savedPatch(s);

      s.resolve(SaveClientSettings, DEFAULT_SETTINGS);

      const top = yield* openSettings(MAX_TERMINAL_FONT_SIZE);

      top.click(button("Larger terminal text")).expectExact(SaveClientSettings);

      assert.deepStrictEqual(
        [larger, savedPatch(top)],
        [
          { patch: { terminalFontSize: 14 } },
          { patch: { terminalFontSize: MAX_TERMINAL_FONT_SIZE } },
        ]
      );
      top.resolve(SaveClientSettings, DEFAULT_SETTINGS);
    })
  );

  it.effect("saves the terminal font as typed, without outer spaces", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(13);

      s.type(HtmlLocator.label("Terminal font"), "  JetBrains Mono ")
        .click(button("Save font"))
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(savedPatch(s), {
        patch: { terminalFontFamily: "JetBrains Mono" },
      });
      s.resolve(SaveClientSettings, DEFAULT_SETTINGS);
    })
  );
});
