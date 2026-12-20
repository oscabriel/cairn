import { AttachmentId } from "@cairn/domain/Ids";
import type { AttachmentRef, PermissionMode } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Predicate, Stream } from "effect";
import { Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { EMPTY_HELD } from "../src/domain/DraftStore.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  COMPOSER_COLLAPSED_ATTRIBUTE,
  draftPreviewOf,
  footerLayoutOf,
  observeComposerLeaves,
  watchCollapseSetting,
} from "../src/features/thread/ComposerFooter.ts";
import { StashDraft } from "../src/features/thread/PromptStash.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { VerifyDraftAttachments } from "../src/queries/BrainCommands.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import {
  BRAIN_A,
  brainSettings,
  PROJECT,
  RECEIPT,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

const WIDTH_KEY = `composer-width:"${THREAD}"`;

const LEAVES = Subscription.keyOf("composer-leaves", THREAD);

const COLLAPSE = "composer-collapse";

const NOTES: AttachmentRef = {
  id: AttachmentId.make("att-notes"),
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
  kind: "text",
  sha256: "a".repeat(64),
};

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

const press = (pointerType: string) =>
  new PointerEvent("pointerdown", { bubbles: true, pointerType });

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
    modes: PICKABLE_MODES,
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

const sceneAt = (
  width: number,
  mode: PermissionMode = "approval-required",
  working = false
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(
      ComposerNoDeps,
      composerProps(targetOf(mode, working))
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
  footerLayoutOf({
    width: Option.some(width),
    showsFollowUps,
    onHand: false,
    showsStash,
  }).folded;

describe("the composer footer's layout", () => {
  it("keeps the paperclip and send inline at 320 px and folds the model, mode and checkout into More", () => {
    assert.deepStrictEqual(
      footerLayoutOf({
        width: Option.some(320),
        showsFollowUps: false,
        onHand: false,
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
        onHand: false,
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
      [[], ["model", "mode", "workspace"]]
    );
  });

  it("keeps every control inline until the composer has been measured", () => {
    assert.deepStrictEqual(
      footerLayoutOf({
        width: Option.none(),
        showsFollowUps: true,
        onHand: false,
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
        .toHaveCount(4)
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
    "stashes the draft from More, and offers nothing to stash without one",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneAt(320);

        s.childEmit(KitMenu, MORE_MENU, openedMore)
          .expect(Locator.attr("data-slot", "more-stash"))
          .toHaveText("Stash this prompt")
          .childEmit(
            KitMenu,
            MORE_MENU,
            MenuEvents.Picked({ value: "more:stash" })
          )
          .expect(moreMenu)
          .toHaveAttributes({ "data-closed": "" });

        assert.deepStrictEqual(
          s.pending.map((held) => held.command.name),
          []
        );

        s.type(message, "Water the beds")
          .childEmit(KitMenu, MORE_MENU, openedMore)
          .childEmit(
            KitMenu,
            MORE_MENU,
            MenuEvents.Picked({ value: "more:stash" })
          )
          .expectExact(StashDraft)
          .expect(moreMenu)
          .toHaveAttributes({ "data-closed": "" })
          .resolve(StashDraft, {
            id: "stash-1",
            scope: THREAD,
            brainId: BRAIN_A,
            text: "Water the beds",
            attachments: [],
            stashedAt: 1000,
          })
          .expect(message)
          .toHaveValue("");
      })
  );

  it.effect("folds into More while Queue, Steer and Stop share the row", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(500, "approval-required", true);

      s.expect(more)
        .toBeAbsent()
        .type(message, "Water the beds")
        .expect(more)
        .toExist()
        .expect(footer)
        .toHaveAttributes({ "data-folded": "model mode workspace" });
    })
  );

  it.effect("folds into More while the stash button shows", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(400);

      s.expect(more)
        .toBeAbsent()
        .subscription(
          Subscription.keyOf("prompt-stash"),
          ComposerMessage.ListedStash({
            entries: [
              {
                id: "stash-1",
                scope: THREAD,
                brainId: BRAIN_A,
                text: "Plan the beds",
                attachments: [],
                stashedAt: 1000,
              },
            ],
          })
        )
        .expect(more)
        .toExist();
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
    "rests again after a press or focus outside it, not when focus goes nowhere",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneAt(768);

        s.subscription(
          COLLAPSE,
          ComposerMessage.ChangedCollapseSetting({ collapsed: true })
        )
          .expect(preview)
          .toHaveText("Write to this thread")
          .focus(message)
          .blur(message)
          .expect(composer)
          .toHaveAttributes({ "data-collapsed": "false" })
          .subscription(LEAVES, ComposerMessage.LeftComposer())
          .expect(composer)
          .toHaveAttributes({ "data-collapsed": "true" });
      })
  );

  it.effect("stays open while the box holds focus", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.subscription(
        COLLAPSE,
        ComposerMessage.ChangedCollapseSetting({ collapsed: true })
      )
        .focus(message)
        .subscription(LEAVES, ComposerMessage.LeftComposer())
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" })
        .blur(message)
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "true" });
    })
  );

  it.effect("opens for the model picker's key and holds the picker", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.subscription(
        COLLAPSE,
        ComposerMessage.ChangedCollapseSetting({ collapsed: true })
      )
        .fireDocument("keydown", {
          key: "M",
          code: "KeyM",
          ctrl: true,
          shift: true,
        })
        .expectDefaultPrevented()
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" });

      assert.deepStrictEqual(
        openRequestOf(s.view, `model:${THREAD}`),
        Option.some({ count: 1, part: "models" })
      );
    })
  );

  it.effect("stays open while the permission menu is open", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.subscription(
        COLLAPSE,
        ComposerMessage.ChangedCollapseSetting({ collapsed: true })
      )
        .fireDocument("keydown", {
          key: "A",
          code: "KeyA",
          ctrl: true,
          shift: true,
        })
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" })
        .expect(Locator.attr("data-slot", "permission-menu"))
        .toHaveAttributes({ "data-open": "" });
    })
  );

  it.effect("counts the draft's files in the resting line", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.subscription(
        Subscription.keyOf("draft-load", THREAD),
        ComposerMessage.LoadedDraft({
          held: {
            ...EMPTY_HELD,
            draft: { text: "Read the notes", attachments: [NOTES] },
          },
        })
      )
        .expectExact(VerifyDraftAttachments)
        .resolve(VerifyDraftAttachments, [
          { attachmentId: NOTES.id, kept: true },
        ])
        .subscription(
          COLLAPSE,
          ComposerMessage.ChangedCollapseSetting({ collapsed: true })
        )
        .expect(Locator.attr("data-slot", "composer-preview-files"))
        .toHaveText("1 file")
        .expect(Locator.attr("data-slot", "composer-preview-line"))
        .toHaveText("Read the notes");
    })
  );

  it.effect("keeps a new thread's composer open", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComposerNoDeps, {
        ...composerProps(targetOf("approval-required")),
        target: ComposerTarget.Hero({ projectId: PROJECT }),
      });
      s.loaded("settings", viewOf(brainSettings()));

      s.subscription(
        COLLAPSE,
        ComposerMessage.ChangedCollapseSetting({ collapsed: true })
      )
        .expect(composer)
        .toHaveAttributes({ "data-collapsed": "false" })
        .expect(preview)
        .toBeAbsent();
    })
  );

  it.effect("stays open while the setting is off", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(768);

      s.focus(message)
        .blur(message)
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

describe("leaving the composer", () => {
  it.effect(
    "hears a press or focus outside it, not inside it, not a touch that may scroll, and not while its model picker is open",
    () =>
      Effect.gen(function* () {
        const form = document.createElement("form");
        const inside = document.createElement("button");
        const outside = document.createElement("button");
        const picker = document.createElement("div");
        form.dataset.composerScope = "leaves";
        picker.dataset.slot = "model-picker-popover";
        form.append(inside);
        document.body.append(form, outside);

        const seen = yield* Stream.runCollect(
          observeComposerLeaves("leaves").pipe(Stream.take(3))
        ).pipe(Effect.forkChild);

        yield* Effect.yieldNow;
        inside.dispatchEvent(press("mouse"));
        outside.dispatchEvent(press("mouse"));
        outside.dispatchEvent(press("touch"));
        inside.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        form.append(picker);
        outside.dispatchEvent(press("pen"));
        picker.remove();
        outside.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));

        const leaves = yield* Fiber.join(seen);
        form.remove();
        outside.remove();

        assert.deepStrictEqual(leaves, ["press", "focus", "press"]);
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
      const collapsed = { ...DEFAULT_SETTINGS, composerCollapsed: true };
      s.keepPending("settings").keepPending("executor");

      s.expect(HtmlLocator.role("group", { name: "Composer" }))
        .toHaveText(/Open.*One line when idle/u)
        .click(HtmlLocator.role("button", { name: "One line when idle" }))
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { composerCollapsed: true },
      });
      s.resolve(SaveClientSettings, collapsed);
    })
  );
});
