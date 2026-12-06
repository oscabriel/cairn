// Scene tests for the glyphs: each status mark draws its own icon hidden from assistive
// technology, and the busy mark turns only when motion is allowed.

import { assert, describe, it } from "@effect/vitest";
import { Locator } from "effect/ui/testing";

import { markOfTone, STATUS_MARKS, statusGlyph } from "./Glyph.ts";
import { runScene } from "./SceneFixture.ts";
import { TONES } from "./Tone.ts";

const mark = (name: string) => Locator.attr("data-glyph", name);

describe("the status glyphs", () => {
  it("draws one hidden icon per mark, and spins only the busy one when motion is allowed", () => {
    runScene(
      (h) => STATUS_MARKS.map((each) => statusGlyph(h, each, "regular")),
      (scene) => {
        scene
          .expect(
            Locator.inside(Locator.attr("data-glyph"), Locator.tag("svg"))
          )
          .toHaveCount(STATUS_MARKS.length)
          .expect(
            Locator.inside(
              mark("done"),
              Locator.and(
                Locator.tag("svg"),
                Locator.className("icon-circle-check")
              )
            )
          )
          .toHaveAttribute("aria-hidden", "true")
          .expect(
            Locator.and(
              mark("busy"),
              Locator.className("motion-safe:animate-spin")
            )
          )
          .toExist()
          .expect(
            Locator.and(
              mark("done"),
              Locator.className("motion-safe:animate-spin")
            )
          )
          .toBeAbsent();

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("gives every tone a distinct mark", () => {
    assert.strictEqual(new Set(TONES.map(markOfTone)).size, TONES.length);
  });
});
