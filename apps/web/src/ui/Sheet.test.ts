// Scene and play tests for the sheet: in a pane it is a dialog named by its title, not modal,
// closed by its close button or a tap on its scrim, and with no close button when nothing closes
// it; over the page it is the kit's `Dialog` drawn as a sheet, modal, its scrim, title and close
// button the dialog's own, and nothing while the dialog is closed; as a modal sheet its caller
// keeps whether it is open, each dialog is keyed by its id, and Escape, the scrim and Close come
// back as the caller's close while the dialog's other news changes nothing; as a column it is a
// named region, not modal. A bottom sheet on the phone; from `sm` or `md` its kind.

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator, TestHost } from "effect/ui/testing";

import { Message, runScene, sent, sentLocator } from "./SceneFixture.ts";
import {
  modalSheet,
  sheet,
  sheetClass,
  sheetDefaults,
  sideColumn,
} from "./Sheet.ts";

const draw = (h: Html.H<Message>) => [
  sheet(
    h,
    {
      ...sheetDefaults<Message>("criteria", "Criteria"),
      onClose: Option.some(sent("close")),
      attributes: { "data-testid": "closable" },
      scrimAttributes: { "data-testid": "closable-scrim" },
    },
    [h.p("Body")],
    [h.span.attr("data-testid", "action").children("Done")]
  ),
  sheet(
    h,
    {
      ...sheetDefaults<Message>("steps", "Steps"),
      attributes: { "data-testid": "fixed" },
    },
    [],
    []
  ),
  h.div.attr("data-testid", "shown").children(
    modalSheet(
      h,
      {
        ...sheetDefaults<Message>("over", "Over the page"),
        role: "alertdialog",
        onClose: sent("close"),
        attributes: { "data-testid": "viewport-panel" },
      },
      [h.p("Shown body")],
      []
    )
  ),
  h.div.attr("data-testid", "hidden").children(
    modalSheet(
      h,
      {
        ...sheetDefaults<Message>("hidden", "Hidden sheet"),
        role: "dialog",
        open: false,
        onClose: sent("close"),
      },
      [],
      []
    )
  ),
];

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

/** `locator`'s matches when they also carry the class token `name`. */
const withClass = (locator: Locator.Locator, name: string) =>
  Locator.and(locator, Locator.className(name));

const close = HtmlLocator.role("button", { name: "Close" });

const scrim = Locator.attr("data-slot", "sheet-scrim");

describe("the sheet in a pane", () => {
  it("is a dialog named by its title, and not modal", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.role("dialog", { name: "Criteria" }))
        .toExist()
        .expect(Locator.testId("closable"))
        .toHaveAttribute("aria-modal", false)
        .expect(withClass(Locator.testId("closable"), "absolute"))
        .toExist()
        .expect(HtmlLocator.role("dialog", { name: "Steps" }))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("closes from its close button and from its scrim", () => {
    runScene(draw, (scene) => {
      scene
        .click(within("closable", close))
        .click(
          Locator.and(
            Locator.testId("closable-scrim"),
            Locator.inside(Locator.attr("data-placement", "contained"), scrim)
          )
        )
        .expect(sentLocator)
        .toHaveText("close,close");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws no close button when nothing closes it", () => {
    runScene(draw, (scene) => {
      scene.expect(within("fixed", close)).toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("shows its actions in a footer only when it has some", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("closable", Locator.testId("action")))
        .toExist()
        .expect(within("fixed", Locator.tag("footer")))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });
});

describe("the sheet over the page", () => {
  it("draws the kit's dialog as a fixed sheet with its role, title and close button", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("shown", Locator.attr("data-slot", "sheet")))
        .toHaveAttribute("data-placement", "viewport")
        .expect(HtmlLocator.role("alertdialog", { name: "Over the page" }))
        .toHaveAttributes({ id: "over", "aria-modal": "true" })
        .expect(withClass(Locator.testId("viewport-panel"), "fixed"))
        .toExist()
        .expect(
          within(
            "viewport-panel",
            HtmlLocator.role("heading", { name: "Over the page" })
          )
        )
        .toExist()
        .expect(within("viewport-panel", close))
        .toExist()
        .expect(within("shown", withClass(scrim, "bg-scrim")))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws nothing inside the dialog while it is closed", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("hidden", Locator.text("Hidden sheet")))
        .toBeAbsent()
        .expect(within("hidden", scrim))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("is a bottom sheet on the phone; a panel floats from sm and docks from lg, a dialog is a card from md", () => {
    const kinds = ["panel", "dialog", "thread"] as const;

    runScene(
      (h) =>
        kinds.map((kind) =>
          h.div.attr("data-testid", kind).class(sheetClass("viewport", kind))
        ),
      (scene) => {
        for (const kind of kinds) {
          scene
            .expect(withClass(Locator.testId(kind), "bottom-0"))
            .toExist()
            .expect(
              withClass(Locator.testId(kind), "rounded-t-(--radius-large)")
            )
            .toExist();
        }

        scene
          .expect(withClass(Locator.testId("panel"), "sm:top-(--space-3)"))
          .toExist()
          .expect(withClass(Locator.testId("panel"), "lg:right-0"))
          .toExist()
          .expect(withClass(Locator.testId("dialog"), "md:top-24"))
          .toExist()
          .expect(withClass(Locator.testId("dialog"), "md:max-w-lg"))
          .toExist()
          .expect(withClass(Locator.testId("thread"), "md:max-w-[45rem]"))
          .toExist();

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});

/** A caller that keeps whether its modal sheet is open, as the shell keeps its overlays'. */
const Overlay = Html.component({
  name: "SheetOverlayFixture",
  model: Schema.Struct({
    isOpen: Schema.Boolean,
    sent: Schema.Array(Schema.String),
  }),
  message: Message,
}).make({
  init: () => ({ isOpen: true, sent: [] }),
  update: {
    Sent: ($, { what }) =>
      $.evolve({
        isOpen: (isOpen) => isOpen && what !== "close",
        sent: (items) => [...items, what],
      }),
  },
  view: (h, model) =>
    h.div.children(
      model.isOpen &&
        modalSheet(
          h,
          {
            ...sheetDefaults<Message>("rename", "Rename thread"),
            kind: "dialog",
            role: "dialog",
            onClose: sent("close"),
            attributes: { "data-testid": "modal-panel" },
          },
          [h.input.id("rename-field")],
          []
        ),
      h.output.attr("data-testid", "sent").children(model.sent.join(","))
    ),
});

/** A modal sheet named and identified by `id`, with nothing in it. */
const plainModal = (h: Html.H<Message>, id: string) =>
  modalSheet(
    h,
    {
      ...sheetDefaults<Message>(id, id),
      kind: "dialog",
      role: "dialog",
      onClose: sent(`close ${id}`),
    },
    [],
    []
  );

describe("the sheet as a modal over the page", () => {
  it.effect(
    "is a modal dialog named by its title, closes from Close as its caller's close, and leaves",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Overlay, {});

        yield* play
          .expect(HtmlLocator.role("dialog", { name: "Rename thread" }))
          .toHaveAttributes({ id: "rename", "aria-modal": "true" });
        yield* play.click(within("modal-panel", close));
        yield* play.expect(Locator.testId("modal-panel")).toBeAbsent();
        yield* play.expect(sentLocator).toHaveText("close");

        assert.strictEqual(Locator.textOf(play.root.get(sentLocator)), "close");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("closes from a tap on its scrim as its caller's close", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Overlay, {});

      yield* play.click(scrim);
      yield* play.expect(Locator.testId("modal-panel")).toBeAbsent();

      assert.strictEqual(Locator.textOf(play.root.get(sentLocator)), "close");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it("keys each dialog by its id, so one opened beside another is never patched into it", () => {
    // Two overlays drawn as siblings, the second opened while the first is open: unkeyed, the
    // renderer would patch the open dialog's element into the new one, whose mount then never
    // runs, so it never takes the keyboard.
    runScene(
      (h) => [plainModal(h, "scratch-overlay"), plainModal(h, "add-project")],
      (scene) => {
        scene
          .childEmit(
            Dialog,
            "add-project",
            DialogEvents.RequestedClose({ reason: "close-press" })
          )
          .childEmit(
            Dialog,
            "scratch-overlay",
            DialogEvents.RequestedClose({ reason: "close-press" })
          )
          .expect(sentLocator)
          .toHaveText("close add-project,close scratch-overlay");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("maps Escape and the scrim to the caller's close, and every other dialog event to nothing", () => {
    runScene(
      (h) => [plainModal(h, "rename")],
      (scene) => {
        scene
          .childEmit(
            Dialog,
            "rename",
            DialogEvents.RequestedClose({ reason: "escape-key" })
          )
          .childEmit(
            Dialog,
            "rename",
            DialogEvents.RequestedClose({ reason: "outside-press" })
          )
          .childEmit(
            Dialog,
            "rename",
            DialogEvents.RequestedOpen({ triggerId: null })
          )
          .childEmit(Dialog, "rename", DialogEvents.Settled({ open: true }))
          .expect(sentLocator)
          .toHaveText("close rename,close rename");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});

describe("the sheet as a column", () => {
  it("is a named region beside the page, not modal, closed by its button", () => {
    runScene(
      (h) => [
        sideColumn(
          h,
          {
            ...sheetDefaults<Message>("work", "Work"),
            layout: "list",
            onClose: Option.some(sent("close")),
            attributes: { "data-testid": "column" },
          },
          [h.p("Children")],
          []
        ),
      ],
      (scene) => {
        scene
          .expect(HtmlLocator.role("complementary", { name: "Work" }))
          .toExist()
          .expect(Locator.testId("column"))
          .toHaveAttribute("aria-modal", false)
          .expect(withClass(Locator.testId("column"), "w-[22rem]"))
          .toExist()
          .click(close)
          .expect(sentLocator)
          .toHaveText("close");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});
