// Scene and play tests for the disclosure: its header says whether it is open and which body it
// controls, toggles from a click (Enter and Space are a native button's own click), sends nothing
// while disabled, and holds its body only while open. The toggle crosses into the kit's
// `Collapsible`, so it runs as an `HtmlPlay`; what the view shows runs as an `HtmlScene`.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { disclosure } from "./Disclosure.ts";
import { componentOf, runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const toggled =
  (id: string) =>
  (isOpen: boolean): Message =>
    sent(`${id}:${isOpen ? "open" : "fold"}`);

const draw = (h: Html.H<Message>) => [
  disclosure(
    h,
    {
      id: "fold",
      isOpen: false,
      onToggle: toggled("fold"),
      isDisabled: false,
      attributes: { "data-testid": "folded" },
    },
    {
      glyph: Option.none(),
      title: "Worked for 4m",
      tally: Option.some(
        h.span.attr("data-testid", "tally").children("4 agents")
      ),
      body: [h.p("Folded body")],
    }
  ),
  disclosure(
    h,
    {
      id: "phase",
      isOpen: true,
      onToggle: toggled("phase"),
      isDisabled: false,
      attributes: { "data-testid": "open" },
    },
    {
      glyph: Option.none(),
      title: "Build",
      tally: Option.none(),
      body: [
        h.ul.attr("aria-label", "Build steps").children(h.li("Port the panel")),
      ],
    }
  ),
  disclosure(
    h,
    {
      id: "previous",
      isOpen: false,
      onToggle: toggled("previous"),
      isDisabled: true,
      attributes: { "data-testid": "disabled" },
    },
    {
      glyph: Option.none(),
      title: "Previous agents",
      tally: Option.none(),
      body: [],
    }
  ),
];

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

describe("the next disclosure", () => {
  it("says whether it is open, and controls its body only while open", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("folded"))
        .toHaveAttributes({ "aria-expanded": "false", "aria-controls": false })
        .expect(Locator.text("Folded body"))
        .toBeAbsent()
        .expect(Locator.testId("open"))
        .toHaveAttribute("aria-expanded", "true");

      const controls = scene.get(Locator.testId("open")).attrs?.[
        "aria-controls"
      ];

      assert.isDefined(controls);

      scene
        .expect(Locator.attr("id", controls ?? ""))
        .toHaveAttribute("data-slot", "disclosure-body")
        .expect(HtmlLocator.role("list", { name: "Build steps" }))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it.effect(
    "toggles from a click on its native button, and sends nothing while disabled",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(componentOf(draw), {});

        yield* play
          .expect(Locator.and(Locator.testId("folded"), Locator.tag("button")))
          .toHaveAttribute("type", "button");
        yield* play.click(Locator.testId("folded"));
        yield* play.click(Locator.testId("open"));
        yield* play
          .expect(Locator.testId("disabled"))
          .toHaveAttribute("aria-disabled", "true");
        yield* play.expect(Locator.testId("disabled")).toBeDisabled();
        yield* play.expect(sentLocator).toHaveText("fold:open,phase:fold");

        assert.strictEqual(
          Locator.textOf(play.root.get(sentLocator)),
          "fold:open,phase:fold"
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it("keeps its header one line: the title truncates and the tally keeps its slot", () => {
    runScene(draw, (scene) => {
      scene
        .expect(
          within(
            "folded",
            Locator.and(
              Locator.text("Worked for 4m"),
              Locator.className("truncate")
            )
          )
        )
        .toExist()
        .expect(
          within(
            "folded",
            Locator.and(
              Locator.attr("data-slot", "disclosure-tally"),
              Locator.className("shrink-0")
            )
          )
        )
        .toExist()
        .expect(
          Locator.and(Locator.testId("folded"), Locator.className("min-h-9"))
        )
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });
});
