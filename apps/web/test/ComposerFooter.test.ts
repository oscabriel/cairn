import type { PermissionMode } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Predicate, Stream } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import {
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  COMPOSER_COLLAPSED_ATTRIBUTE,
  draftPreviewOf,
  footerLayoutOf,
  watchCollapseSetting,
} from "../src/features/thread/ComposerFooter.ts";
import {
  SettingsPageEvents,
  SettingsPageNoDeps,
} from "../src/pages/SettingsPage.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import {
  BRAIN_A,
  brainSettings,
  RECEIPT,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

const WIDTH_KEY = `composer-width:"${THREAD}"`;

const composer = Locator.attr("data-slot", "composer");

const footer = Locator.attr("data-slot", "composer-footer");

const more = Locator.attr("data-slot", "composer-more");

const moreMenu = Locator.attr("data-slot", "composer-more-menu");

const modePicker = Locator.attr("data-slot", "permission-mode");

const attach = Locator.attr("data-slot", "attach");

const send = HtmlLocator.role("button", { name: "Send" });

const message = HtmlLocator.role("textbox", { name: "Message" });

const preview = Locator.attr("data-slot", "composer-preview");

const MORE_MENU = `more:${THREAD}`;

const openedMore = MenuEvents.RequestedOpen({
  reason: "trigger-press",
  triggerId: null,
});

const childProps = (node: unknown, key: string): Option.Option<unknown> => {
  if (Predicate.isIterable(node) && !Predicate.isString(node)) {
    return Option.firstSomeOf([...node].map((each) => childProps(each, key)));
  }

  if (
    Predicate.hasProperty(node, "_tag") &&
    node._tag === "Child" &&
    Predicate.hasProperty(node, "key") &&
    node.key === key &&
    Predicate.hasProperty(node, "props")
  ) {
    return Option.some(node.props);
  }

  return Predicate.hasProperty(node, "children") &&
    Predicate.isIterable(node.children)
    ? Option.firstSomeOf(
        [...node.children].map((each) => childProps(each, key))
      )
    : Option.none();
};

const openRequestOf = (node: unknown, key: string) =>
  Option.flatMap(childProps(node, key), (props) =>
    Predicate.hasProperty(props, "openRequest")
      ? Option.some(props.openRequest)
      : Option.none()
  );

const targetOf = (mode: PermissionMode, working = false) =>
  ComposerTarget.Thread({
    threadId: THREAD,
    model: Option.some(SONNET),
    permissions: { mode, allow: [] },
    modeCeiling: "full-access",
    working,
    stopRequested: false,
  });

const composerProps = (target: ComposerTarget) =>
  ({
    brainId: BRAIN_A,
    target,
    sendShortcut: "enter",
    followUp: "queue",
    workspaceLabel: "Project checkout",
    placeholder: "Write to this thread",
    history: [],
  }) as const;

const sceneAt = (width: number, mode: PermissionMode = "approval-required") =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(
      ComposerNoDeps,
      composerProps(targetOf(mode))
    );
    s.loaded("settings", viewOf(brainSettings()));
    s.subscription(WIDTH_KEY, ComposerMessage.MeasuredWidth({ width }));

    return s;
  });

const foldedAt = (
  width: number,
  showsFollowUps: boolean,
  showsStash: boolean
) =>
  footerLayoutOf({ width: Option.some(width), showsFollowUps, showsStash })
    .folded;

describe("the composer footer's layout", () => {
  it("keeps the paperclip and send inline at 320 px and folds the model, mode and checkout into More", () => {
    assert.deepStrictEqual(
      footerLayoutOf({
        width: Option.some(320),
        showsFollowUps: false,
        showsStash: false,
      }).folded,
      ["model", "mode", "workspace"]
    );
  });

  it("keeps every control inline at 768 px", () => {
    assert.deepStrictEqual(
      footerLayoutOf({
        width: Option.some(768),
        showsFollowUps: false,
        showsStash: false,
      }).folded,
      []
    );
  });

  it("folds the pickers sooner while Queue, Steer and Stop share the row", () => {
    assert.deepStrictEqual(
      [foldedAt(500, false, false), foldedAt(500, true, false)],
      [[], ["model", "mode", "workspace"]]
    );
  });

  it("folds the pickers sooner while the stash button shows", () => {
    assert.deepStrictEqual(
      [foldedAt(400, false, false), foldedAt(400, false, true)],
      [["workspace"], ["model", "mode", "workspace"]]
    );
  });

  it("keeps every control inline until the composer has been measured", () => {
    assert.deepStrictEqual(
      footerLayoutOf({
        width: Option.none(),
        showsFollowUps: true,
        showsStash: false,
      }).folded,
      []
    );
  });
});

describe("the composer footer at phone width", () => {
  it.effect(
    "shows the paperclip, Send and More, and no permission picker",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneAt(320);

        s.expect(attach)
          .toExist()
          .expect(send)
          .toExist()
          .expect(more)
          .toHaveAttributes({ "aria-label": "More composer controls" })
          .expect(modePicker)
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "workspace-label"))
          .toBeAbsent()
          .expect(footer)
          .toHaveAttributes({ "data-folded": "model mode workspace" });
      })
  );

  it.effect("lists the model, the modes and the checkout under More", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(320);

      s.childEmit(KitMenu, MORE_MENU, openedMore)
        .expect(moreMenu)
        .toExist()
        .expect(Locator.attr("data-slot", "more-model"))
        .toHaveText("Sonnet 4.6")
        .expect(Locator.attr("data-slot", "mode-description"))
        .toHaveCount(3)
        .expect(Locator.attr("data-slot", "more-workspace"))
        .toHaveText("Project checkout");
    })
  );

  it.effect("opens the model picker from More's model row", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(320);

      s.childEmit(KitMenu, MORE_MENU, openedMore)
        .expect(moreMenu)
        .toHaveAttributes({ "data-open": "" })
        .childEmit(
          KitMenu,
          MORE_MENU,
          MenuEvents.Picked({ value: "more:model" })
        );

      assert.deepStrictEqual(
        openRequestOf(s.view, `model:${THREAD}`),
        Option.some({ count: 1, part: "models" })
      );
      s.expect(moreMenu).toHaveAttributes({ "data-closed": "" });
    })
  );

  it.effect("sets the thread's permissions from More", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(320);

      s.childEmit(KitMenu, MORE_MENU, openedMore)
        .childEmit(
          KitMenu,
          MORE_MENU,
          MenuEvents.Picked({ value: "full-access" })
        )
        .expectExact(CairnUi.SetPermissions);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          permissions: { mode: "full-access", allow: [] },
        },
      });
      s.resolve(CairnUi.SetPermissions, RECEIPT);
    })
  );

  it.effect(
    "opens More from the permission key while the pickers are folded",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneAt(320);

        s.fireDocument("keydown", {
          key: "A",
          code: "KeyA",
          ctrl: true,
          shift: true,
        })
          .expectDefaultPrevented()
          .expect(moreMenu)
          .toExist();
      })
  );
});

describe("the composer footer at desktop width", () => {
  it.effect("keeps the model, the mode and the checkout inline", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.expect(more)
        .toBeAbsent()
        .expect(modePicker)
        .toExist()
        .expect(Locator.attr("data-slot", "workspace-label"))
        .toHaveText("Project checkout")
        .expect(footer)
        .toHaveAttributes({ "data-folded": "" });
    })
  );
});

describe("the collapsed composer", () => {
  it("previews the first line that has text and counts the rest", () => {
    assert.deepStrictEqual(
      draftPreviewOf("\n  Water the beds\nthen the pots\n\nand the lawn\n"),
      {
        firstLine: Option.some("Water the beds"),
        moreLines: 2,
      }
    );
    assert.deepStrictEqual(draftPreviewOf("  \n"), {
      firstLine: Option.none(),
      moreLines: 0,
    });
  });

  it.effect("shows the draft's first line until the box takes focus", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.type(message, "Water the beds\nthen the pots")
        .subscription(
          "composer-collapse",
          ComposerMessage.ChangedCollapseSetting({ collapsed: true })
        )
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "true" })
        .expect(Locator.attr("data-slot", "composer-preview-line"))
        .toHaveText("Water the beds")
        .expect(Locator.attr("data-slot", "composer-preview-more"))
        .toHaveText("+1 line")
        .expect(send)
        .toExist()
        .focus(message)
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" })
        .expect(preview)
        .toBeAbsent()
        .expect(modePicker)
        .toExist();
    })
  );

  it.effect(
    "folds again when focus leaves the composer, not when it moves inside",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneAt(768);

        s.subscription(
          "composer-collapse",
          ComposerMessage.ChangedCollapseSetting({ collapsed: true })
        )
          .expect(preview)
          .toHaveText("Write to this thread")
          .focus(message)
          .fire(composer, "focusout", { within: true, disabled: false })
          .expectIgnored()
          .expect(composer)
          .toHaveAttributes({ "data-collapsed": "false" })
          .fire(composer, "focusout", { within: false, disabled: false })
          .expect(composer)
          .toHaveAttributes({ "data-collapsed": "true" });
      })
  );

  it.effect("stays open while the setting is off", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.fire(composer, "focusout", { within: false, disabled: false })
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" })
        .expect(preview)
        .toBeAbsent();
    })
  );

  it.effect("follows the collapse setting the root element carries", () =>
    Effect.gen(function* () {
      const root = document.createElement("div");
      root.setAttribute(COMPOSER_COLLAPSED_ATTRIBUTE, "false");

      const seen = yield* Stream.runCollect(
        watchCollapseSetting(root).pipe(Stream.take(3))
      ).pipe(Effect.forkChild);

      yield* Effect.yieldNow;
      root.setAttribute(COMPOSER_COLLAPSED_ATTRIBUTE, "true");
      yield* Effect.yieldNow;
      root.setAttribute(COMPOSER_COLLAPSED_ATTRIBUTE, "false");

      assert.deepStrictEqual(yield* Fiber.join(seen), [false, true, false]);
    })
  );
});

describe("the composer collapse setting", () => {
  it.effect("is offered in This browser and saved when picked", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        brainId: BRAIN_A,
        brainUrl: "https://attic.example",
        brainName: "Attic",
        clientSettings: DEFAULT_SETTINGS,
      });
      const folded = { ...DEFAULT_SETTINGS, composerCollapsed: true };
      s.keepPending("settings").keepPending("executor");

      s.expect(HtmlLocator.role("group", { name: "Composer" }))
        .toHaveText(/Open.*One line when idle/u)
        .click(HtmlLocator.role("button", { name: "One line when idle" }))
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { composerCollapsed: true },
      });
      s.resolve(SaveClientSettings, folded).emitted(
        SettingsPageEvents.ChangedClientSettings({ settings: folded })
      );
    })
  );
});
