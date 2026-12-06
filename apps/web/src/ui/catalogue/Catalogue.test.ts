// Tests for the look catalogue: it opens in the theme its address names (dark otherwise), its
// switch changes it, it offers no look switch (one look, Stone revised), it has a section for
// every primitive, its live specimens work (a toggle chip, the field, the disclosures, and the
// sheet over the page through the kit's dialog), and every state has a name a judge can point at.
// What the view shows runs as an `HtmlScene`; the disclosures and the sheet cross into the kit's
// `Collapsible` and `Dialog`, so they run as an `HtmlPlay`.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { attachmentsCommandLayers } from "../../attachments/Command.ts";
import { CairnConnection } from "../../connection/Connection.ts";
import { Catalogue, initialOf } from "./Catalogue.ts";

const PRIMITIVES = [
  "button",
  "icon-button",
  "chip",
  "status-chip",
  "glyph",
  "row",
  "menu",
  "card",
  "sheet",
  "disclosure",
  "tooltip",
  "field",
  "banner",
  "kbd",
  "meter",
];

/** The catalogue's scene: the address names no theme. */
type CatalogueScene = HtmlScene.Steps<typeof Catalogue>;

const runScene = (steps: (scene: CatalogueScene) => void): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(Catalogue, { search: "" });

        steps(scene);
      })
    )
  );
};

/**
 * The test host beneath what the scratch overlay's composers need: the attachments' Commands over
 * a connection that is never open and a store in memory.
 */
const playLayer = attachmentsCommandLayers.pipe(
  Layer.provideMerge(
    Layer.mergeAll(CairnConnection.layerDisconnected, KeyValueStore.layerMemory)
  ),
  Layer.provideMerge(TestHost.layer())
);

const lookState = (state: string) => Locator.attr("data-look-state", state);

const disclosureHeader = (state: "live" | "states", title: string) =>
  Locator.inside(
    lookState(`disclosure/${state}`),
    HtmlLocator.role("button", { name: new RegExp(title, "u") })
  );

describe("the look catalogue", () => {
  it("opens in the theme its address names, else dark", () => {
    assert.include(initialOf("?theme=light"), { theme: "light" });
    assert.include(initialOf(""), { theme: "dark" });
    assert.include(initialOf("?theme=dim"), { theme: "dark" });
    assert.notProperty(initialOf("?look=stone&theme=light"), "look");
  });

  it("switches theme by the dark class, and has no look switch", () => {
    runScene((scene) => {
      scene
        .expect(Locator.attr("data-ui", "next"))
        .toHaveAttribute("data-look", false)
        .expect(HtmlLocator.role("group", { name: "Look" }))
        .toBeAbsent()
        .expect(
          Locator.and(
            Locator.attr("data-look-catalogue"),
            Locator.className("dark")
          )
        )
        .toExist()
        .click(Locator.testId("look-theme-light"))
        .expect(Locator.attr("data-ui", "next"))
        .toHaveAttribute("data-theme", "light")
        .expect(
          Locator.and(
            Locator.attr("data-look-catalogue"),
            Locator.className("dark")
          )
        )
        .toBeAbsent()
        .expect(Locator.testId("look-theme-light"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.testId("look-theme-dark"))
        .toHaveAttribute("aria-pressed", "false");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("has a section for every primitive, each with named states", () => {
    runScene((scene) => {
      for (const primitive of PRIMITIVES) {
        scene
          .expect(Locator.testId(`look-${primitive}`))
          .toExist()
          .expect(
            Locator.inside(
              Locator.testId(`look-${primitive}`),
              Locator.attr("data-look-state", new RegExp(`^${primitive}/`, "u"))
            )
          )
          .toExist();
      }

      scene.expect(lookState("shell/scratch-thread")).toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("runs its live toggle chip and field", () => {
    runScene((scene) => {
      const open = HtmlLocator.role("button", { name: "Open" });
      const answer = HtmlLocator.label("Answer");

      scene
        .expect(open)
        .toHaveAttribute("aria-pressed", "true")
        .click(open)
        .expect(open)
        .toHaveAttribute("aria-pressed", "false")
        .type(answer, "yes")
        .expect(answer)
        .toHaveValue("yes");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it.effect("opens and folds its live disclosures", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Catalogue, { search: "" });

      yield* play
        .expect(disclosureHeader("live", "Build"))
        .toHaveAttribute("aria-expanded", "true");
      yield* play
        .expect(disclosureHeader("live", "Worked for"))
        .toHaveAttribute("aria-expanded", "false");
      yield* play.click(disclosureHeader("live", "Worked for"));
      yield* play.click(disclosureHeader("live", "Build"));
      yield* play
        .expect(disclosureHeader("live", "Worked for"))
        .toHaveAttribute("aria-expanded", "true");
      yield* play.expect(Locator.text("Edited Steps.ts")).toExist();
      yield* play
        .expect(disclosureHeader("live", "Build"))
        .toHaveAttribute("aria-expanded", "false");
    }).pipe(Effect.scoped, Effect.provide(playLayer))
  );

  it.effect("opens its live sheet over the page, and closes it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Catalogue, { search: "" });
      const sheet = Locator.testId("look-live-sheet");

      yield* play.expect(sheet).toBeAbsent();
      yield* play.click(Locator.testId("look-open-sheet"));
      yield* play.expect(sheet).toExist();
      yield* play
        .expect(
          Locator.inside(
            sheet,
            HtmlLocator.role("heading", { name: "Criteria" })
          )
        )
        .toExist();
      yield* play.click(
        Locator.inside(sheet, HtmlLocator.role("button", { name: "Close" }))
      );
      yield* play.expect(sheet).toBeAbsent();
    }).pipe(Effect.scoped, Effect.provide(playLayer))
  );
});
