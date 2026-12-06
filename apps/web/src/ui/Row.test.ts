// Scene tests for the row: its main area is one button that sends its message, trailing
// actions sit beside it (never inside), the open row says so, a disabled row sends nothing, and the
// key hint hides on a coarse pointer.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Locator } from "effect/ui/testing";

import { buttonDefaults } from "./Button.ts";
import { glyph } from "./Glyph.ts";
import { iconButton } from "./IconButton.ts";
import { kbd } from "./Kbd.ts";
import { Ellipsis } from "./Phosphor.ts";
import { row, rowDefaults } from "./Row.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const draw = (h: Html.H<Message>) => [
  row(
    h,
    {
      ...rowDefaults<Message>(),
      onClick: Option.some(sent("open")),
      isCurrent: true,
      attributes: { "data-testid": "current" },
    },
    {
      leading: Option.none(),
      title: "Port the request card",
      meta: Option.some("4m"),
      hint: Option.some(kbd(h, "1")),
      trailing: [
        iconButton(
          h,
          {
            ...buttonDefaults<Message>(),
            variant: "ghost",
            onClick: Option.some(sent("menu")),
            label: "Thread actions",
            attributes: { "data-testid": "trailing" },
          },
          glyph(h, Ellipsis, "ellipsis", "small")
        ),
      ],
    }
  ),
  row(
    h,
    {
      ...rowDefaults<Message>(),
      onClick: Option.some(sent("disabled")),
      isDisabled: true,
      isEmphasised: true,
      attributes: { "data-testid": "disabled" },
    },
    {
      leading: Option.none(),
      title: "Archived",
      meta: Option.none(),
      hint: Option.none(),
      trailing: [],
    }
  ),
];

/** `locator`'s matches when they also carry the class token `name`. */
const withClass = (locator: Locator.Locator, name: string) =>
  Locator.and(locator, Locator.className(name));

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

describe("the row", () => {
  it("opens from its main area and runs a trailing action on its own", () => {
    runScene(draw, (scene) => {
      scene
        .click(Locator.testId("current"))
        .click(Locator.testId("trailing"))
        .expect(sentLocator)
        .toHaveText("open,menu")
        .expect(within("current", Locator.testId("trailing")))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("marks the open row current, and is a touch target with an inset ring", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("current"))
        .toHaveAttribute("aria-current", "true")
        .expect(Locator.testId("disabled"))
        .toHaveAttribute("aria-current", false)
        .expect(
          withClass(
            Locator.testId("current"),
            "pointer-coarse:min-h-(--hit-target)"
          )
        )
        .toExist()
        .expect(
          withClass(
            Locator.testId("current"),
            "focus-visible:-outline-offset-2"
          )
        )
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("hides its key hint on a coarse pointer and truncates its title", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("current", Locator.attr("data-slot", "kbd")))
        .toExist()
        .expect(
          within(
            "current",
            withClass(Locator.text("Port the request card"), "truncate")
          )
        )
        .toExist()
        .expect(
          withClass(
            Locator.attr("data-slot", "row-hint"),
            "pointer-coarse:hidden"
          )
        )
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("sends nothing while disabled, and draws an emphasised title strong", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("disabled"))
        .toHaveAttributes({ "aria-disabled": "true", disabled: false })
        .click(Locator.testId("disabled"))
        .expectIgnored()
        .expect(sentLocator)
        .toHaveText("")
        .expect(withClass(Locator.text("Archived"), "font-(--weight-strong)"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });
});
