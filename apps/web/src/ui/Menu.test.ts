// Scene tests for the menu panel and tooltip: the panel is a labelled menu of menuitem
// buttons in groups with a separator between them; the active item is marked, a disabled item
// sends nothing, a destructive one takes the failed tone, and hints hide on a coarse pointer. A
// tooltip bubble has its role and the id its trigger names; a control's hover tooltip repeats its
// name hidden from assistive technology and shows only from `md` while hovered or focused.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { kbd } from "./Kbd.ts";
import { menuItemClass, menuPanel } from "./Menu.ts";
import type { MenuItemLook } from "./Menu.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";
import { tooltipBubble, withTooltip } from "./Tooltip.ts";

const look = (label: string, isDestructive = false): MenuItemLook<Message> => ({
  glyph: Option.none(),
  label,
  hint: Option.none(),
  isDestructive,
});

const draw = (h: Html.H<Message>) => [
  menuPanel(h, "Thread actions", [
    {
      heading: Option.some("Thread"),
      items: [
        {
          look: { ...look("Rename"), hint: Option.some(kbd(h, "R")) },
          isActive: true,
          isDisabled: false,
          onClick: Option.some(sent("rename")),
        },
        {
          look: look("Move"),
          isActive: false,
          isDisabled: true,
          onClick: Option.some(sent("move")),
        },
      ],
    },
    {
      heading: Option.none(),
      items: [
        {
          look: look("Archive", true),
          isActive: false,
          isDisabled: false,
          onClick: Option.some(sent("archive")),
        },
      ],
    },
  ]),
  tooltipBubble(h, "tip", "Copy link"),
  withTooltip(h, h.span("trigger"), "Shown"),
];

const rename = HtmlLocator.role("menuitem", { name: /^Rename/u });

const move = HtmlLocator.role("menuitem", { name: "Move" });

const archive = HtmlLocator.role("menuitem", { name: "Archive" });

/** `locator`'s matches when they also carry the class token `name`. */
const withClass = (locator: Locator.Locator, name: string) =>
  Locator.and(locator, Locator.className(name));

describe("the next menu panel", () => {
  it("is a labelled menu of grouped items with a separator between groups", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.role("menu", { name: "Thread actions" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem"))
        .toHaveCount(3)
        .expect(HtmlLocator.role("separator"))
        .toHaveCount(1)
        .expect(Locator.text("Thread", { exact: true }))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("marks the active item, sends a click, and sends nothing from a disabled item", () => {
    runScene(draw, (scene) => {
      scene
        .expect(rename)
        .toHaveAttribute("data-active")
        .expect(move)
        .toHaveAttribute("aria-disabled", "true");

      assert.throws(() => {
        scene.click(move);
      }, /nothing handles "click"/u);

      scene
        .click(archive)
        .click(rename)
        .expect(sentLocator)
        .toHaveText("archive,rename");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws a destructive item in the failed tone on the item itself, and items as touch targets", () => {
    runScene(draw, (scene) => {
      scene
        .expect(archive)
        .toHaveAttribute("data-variant", "destructive")
        .expect(withClass(archive, "text-tone-failed"))
        .toExist()
        .expect(withClass(archive, "text-ink-1"))
        .toBeAbsent()
        .expect(withClass(move, "text-ink-1"))
        .toExist()
        .expect(withClass(move, "text-tone-failed"))
        .toBeAbsent()
        .expect(withClass(archive, "pointer-coarse:min-h-(--hit-target)"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("gives a kit menu's item the tone in its own class", () => {
    runScene(
      (h) =>
        [
          ["Archive", true],
          ["Copy", false],
        ].map(([label, isDestructive]) =>
          h.div
            .attr("data-testid", String(label))
            .class(menuItemClass(isDestructive === true))
            .children(String(label))
        ),
      (scene) => {
        scene
          .expect(withClass(Locator.testId("Archive"), "text-tone-failed"))
          .toExist()
          .expect(withClass(Locator.testId("Archive"), "text-ink-1"))
          .toBeAbsent()
          .expect(withClass(Locator.testId("Copy"), "text-ink-1"))
          .toExist()
          .expect(withClass(Locator.testId("Copy"), "text-tone-failed"))
          .toBeAbsent();

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});

describe("the next tooltip", () => {
  it("is a tooltip with the id its trigger names, and a control's hover tooltip shows only from md", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.role("tooltip"))
        .toHaveAttribute("id", "tip")
        .expect(HtmlLocator.role("tooltip"))
        .toHaveText("Copy link")
        .expect(Locator.text("Shown"))
        .toHaveAttributes({ "data-slot": "tooltip", "aria-hidden": "true" })
        .expect(withClass(Locator.text("Shown"), "hidden"))
        .toExist()
        .expect(
          withClass(Locator.text("Shown"), "md:group-hover/tooltip:block")
        )
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });
});
