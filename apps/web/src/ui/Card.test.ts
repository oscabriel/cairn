// Scene tests for the card and banner: a card's rule takes its tone and its header carries
// the title and aside, the record lines pair labels with values in order, actions appear only when
// there are some; a banner is announced (an alert when failed), with its mark, words and actions.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { banner } from "./Banner.ts";
import { button, buttonDefaults } from "./Button.ts";
import { card, cardText, recordLines } from "./Card.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const draw = (h: Html.H<Message>) => [
  card(
    h,
    {
      tone: "waiting",
      title: "Brief",
      aside: [h.span.attr("data-testid", "aside").children("Go")],
      body: [
        recordLines(h, [
          ["Model", "Opus 5.5"],
          ["Budget", "$2.00"],
        ]),
      ],
      actions: [
        button(
          h,
          {
            ...buttonDefaults<Message>(),
            variant: "primary",
            onClick: Option.some(sent("go")),
            attributes: { "data-testid": "go" },
          },
          ["Go"]
        ),
      ],
    },
    { "data-testid": "brief" }
  ),
  card(
    h,
    {
      tone: "neutral",
      title: "Note",
      aside: [],
      body: [cardText(h, "Only words.")],
      actions: [],
    },
    { "data-testid": "note" }
  ),
  card(
    h,
    {
      tone: "waiting",
      rule: false,
      title: "Request",
      aside: [],
      body: [cardText(h, "Approve this?")],
      actions: [],
    },
    { "data-testid": "request" }
  ),
  banner(
    h,
    {
      tone: "failed",
      mark: Option.none(),
      title: "Run failed.",
      detail: Option.some("The provider refused the login."),
      actions: [],
    },
    { "data-testid": "failed" }
  ),
  banner(
    h,
    {
      tone: "waiting",
      mark: Option.some("warning"),
      title: "Waiting.",
      detail: Option.none(),
      actions: [h.span.attr("data-testid", "retry").children("Retry")],
    },
    { "data-testid": "waiting" }
  ),
];

/** The element `testId` names, when it also carries the class token `name`. */
const withClass = (testId: string, name: string) =>
  Locator.and(Locator.testId(testId), Locator.className(name));

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

describe("the card", () => {
  it("draws its tone's rule, its header and its actions", () => {
    runScene(draw, (scene) => {
      scene
        .expect(withClass("brief", "border-l-tone-waiting"))
        .toExist()
        .expect(Locator.testId("brief"))
        .toHaveAttribute("data-tone", "waiting")
        .expect(within("brief", HtmlLocator.role("heading", { name: "Brief" })))
        .toExist()
        .expect(within("brief", Locator.testId("aside")))
        .toExist()
        .expect(within("brief", Locator.tag("footer")))
        .toExist()
        .click(Locator.testId("go"))
        .expect(sentLocator)
        .toHaveText("go");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("pairs record labels with values in order, and has no footer without actions", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("brief", Locator.tag("dl")))
        .toHaveText("ModelOpus 5.5Budget$2.00")
        .expect(within("note", Locator.tag("footer")))
        .toBeAbsent()
        .expect(withClass("note", "border-l-stroke-2"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws no left rule when told not to, and keeps its tone", () => {
    runScene(draw, (scene) => {
      scene
        .expect(withClass("request", "border-l-3"))
        .toBeAbsent()
        .expect(withClass("request", "border-l-tone-waiting"))
        .toBeAbsent()
        .expect(withClass("request", "border-stroke-1"))
        .toExist()
        .expect(Locator.testId("request"))
        .toHaveAttribute("data-tone", "waiting");

      assert.lengthOf(scene.pending, 0);
    });
  });
});

describe("the next banner", () => {
  it("announces a failure as an alert, and any other hold as a status", () => {
    runScene(draw, (scene) => {
      scene
        .expect(
          Locator.inside(Locator.testId("failed"), HtmlLocator.role("alert"))
        )
        .toExist()
        .expect(
          Locator.inside(Locator.testId("waiting"), HtmlLocator.role("status"))
        )
        .toExist()
        .expect(Locator.testId("failed"))
        .toHaveText("Run failed. The provider refused the login.");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("shows its tone's mark unless it names one, and its actions", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("failed", Locator.attr("data-glyph", "failed")))
        .toExist()
        .expect(within("waiting", Locator.attr("data-glyph", "warning")))
        .toExist()
        .expect(within("waiting", Locator.testId("retry")))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });
});
