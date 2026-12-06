// Scene tests for the button and icon button: a click sends its message; disabled and busy
// buttons stay focusable but send nothing; a toggle says its state; every size is a touch target.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Locator } from "effect/ui/testing";

import { button, buttonDefaults } from "./Button.ts";
import { glyph } from "./Glyph.ts";
import { iconButton } from "./IconButton.ts";
import { Settings } from "./Phosphor.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const draw = (h: Html.H<Message>) => [
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "primary",
      onClick: Option.some(sent("save")),
      attributes: { "data-testid": "save" },
    },
    ["Save"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      onClick: Option.some(sent("disabled")),
      isDisabled: true,
      attributes: { "data-testid": "disabled" },
    },
    ["Disabled"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      size: "small",
      onClick: Option.some(sent("busy")),
      isBusy: true,
      attributes: { "data-testid": "busy" },
    },
    ["Busy"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      isPressed: Option.some(true),
      attributes: { "data-testid": "toggle" },
    },
    ["On"]
  ),
  iconButton(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      onClick: Option.some(sent("settings")),
      label: "Settings",
      attributes: { "data-testid": "icon" },
    },
    glyph(h, Settings, "settings", "regular")
  ),
  iconButton(
    h,
    {
      ...buttonDefaults<Message>(),
      isBusy: true,
      label: "Saving",
      attributes: { "data-testid": "icon-busy" },
    },
    glyph(h, Settings, "settings", "regular")
  ),
];

/** The element `testId` names, when it also carries the class token `name`. */
const withClass = (testId: string, name: string) =>
  Locator.and(Locator.testId(testId), Locator.className(name));

const busyMark = Locator.attr("data-glyph", "busy");

describe("the button", () => {
  it("sends its message on a click, as a button that submits nothing", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("save"))
        .toHaveAttribute("type", "button")
        .expect(withClass("save", "bg-accent-fill"))
        .toExist()
        .click(Locator.testId("save"))
        .expect(sentLocator)
        .toHaveText("save");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("is a touch target on a coarse pointer and draws the focus ring", () => {
    runScene(draw, (scene) => {
      scene
        .expect(withClass("save", "pointer-coarse:min-h-(--hit-target)"))
        .toExist()
        .expect(withClass("save", "pointer-coarse:min-w-(--hit-target)"))
        .toExist()
        .expect(withClass("save", "focus-visible:outline-stroke-focus"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("stays focusable but sends nothing while disabled", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("disabled"))
        .toHaveAttributes({ "aria-disabled": "true", disabled: false })
        .click(Locator.testId("disabled"))
        .expectIgnored()
        .expectDefaultPrevented()
        .expect(sentLocator)
        .toHaveText("");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("shows the busy mark and sends nothing while busy", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("busy"))
        .toHaveAttribute("aria-busy", "true")
        .expect(Locator.inside(Locator.testId("busy"), busyMark))
        .toExist()
        .expect(Locator.testId("save"))
        .toHaveAttribute("aria-busy", false)
        .click(Locator.testId("busy"))
        .expectIgnored()
        .expect(sentLocator)
        .toHaveText("");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("says a toggle's state and nothing on a plain button", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("toggle"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.testId("save"))
        .toHaveAttribute("aria-pressed", false);

      assert.lengthOf(scene.pending, 0);
    });
  });
});

describe("the next icon button", () => {
  it("is named by its label and sends its message", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("icon"))
        .toHaveAccessibleName("Settings")
        .expect(withClass("icon", "w-9"))
        .toExist()
        .click(Locator.testId("icon"))
        .expect(sentLocator)
        .toHaveText("settings");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("swaps its glyph for the busy mark while busy", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.inside(Locator.testId("icon-busy"), busyMark))
        .toExist()
        .expect(
          Locator.inside(
            Locator.testId("icon-busy"),
            Locator.className("icon-settings")
          )
        )
        .toBeAbsent()
        .expect(Locator.testId("icon-busy"))
        .toHaveAccessibleName("Saving");

      assert.lengthOf(scene.pending, 0);
    });
  });
});
