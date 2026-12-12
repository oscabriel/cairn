import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import { App, AppMessage, clientSettingsChanges } from "../src/App.ts";
import {
  applyClientSettings,
  ClientSettings,
  DEFAULT_SETTINGS,
  MAX_SIDEBAR_WIDTH,
} from "../src/domain/ClientSettings.ts";
import type { Settings } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import type { CachedShell } from "../src/domain/ShellCache.ts";
import {
  CachedShells,
  ShellCacheOwner,
} from "../src/features/shell/CachedShells.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import {
  SidebarResize,
  sidebarResizes,
  ThreadListEdge,
  ThreadListEdgeEvents,
} from "../src/features/shell/SidebarEdge.ts";
import { keyTextOf, pressedKey } from "../src/features/shell/ThreadKeys.ts";
import { ConnectBrains } from "../src/queries/BrainCommands.ts";
import {
  LoadClient,
  SaveClientSettings,
  SettingsNotSaved,
} from "../src/queries/ClientCommands.ts";
import { BRAIN_A, viewOf } from "./Fixtures.ts";

const GARDEN = ProjectId.make("project-garden");

const GARDEN_THREAD = ThreadId.make("thread-garden");

const WIDTH_RULE =
  "md:w-[calc(var(--sidebar-width,256px)*var(--font-scale,1))]";

const SIDEBAR: ShellSidebar = shellSidebarOf({
  projects: [
    {
      projectId: GARDEN,
      title: "Garden",
      root: "/home/garden",
      isScratch: false,
      projectThreadId: Option.some(GARDEN_THREAD),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: GARDEN_THREAD,
      projectId: GARDEN,
      lineage: Option.none(),
      title: Option.some("Garden"),
      model: Option.none(),
      run: {
        activity: "idle",
        runId: Option.none(),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      requestedAt: Schema.decodeSync(Schema.DateTimeUtcFromString)(
        "2026-12-01T10:00:00Z"
      ),
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
});

const cachedOf = (brainId: BrainId): CachedShell => ({
  brainId,
  sidebar: SIDEBAR,
  savedAt: 0,
});

const HOME = Route.BrainHome({ brainId: BRAIN_A });

const shellProps = (settings: Partial<Settings> = {}) =>
  ({
    brainId: BRAIN_A,
    brains: [
      {
        brainId: BRAIN_A,
        name: "Attic",
        url: "https://attic.example",
        state: "live",
        problem: Option.none(),
        generation: 1,
      },
    ],
    route: HOME,
    panel: "none",
    overlay: "none",
    clientSettings: { ...DEFAULT_SETTINGS, ...settings },
    brainUrl: "https://attic.example",
  }) as const;

const press = (key: string, code: string, modal = false) => ({
  key,
  code,
  ctrl: true,
  meta: false,
  shift: false,
  alt: false,
  composing: false,
  repeat: false,
  editable: false,
  selectionStart: null,
  selectionEnd: null,
  defaultPrevented: false,
  timeStamp: 0,
  modal,
});

const modB = press("b", "KeyB");

const hasClass = (token: string) =>
  new RegExp(`(^|\\s)${RegExp.escape(token)}(\\s|$)`, "u");

const lacksClass = (token: string) =>
  new RegExp(`^(?!(.*\\s)?${RegExp.escape(token)}(\\s|$))`, "u");

const slot = (name: string) => Locator.attr("data-slot", name);

const frame = slot("sidebar-frame");

const listAside = slot("sidebar");

const separator = HtmlLocator.role("separator", {
  name: "Resize the thread list",
});

interface Stage {
  readonly frame: HTMLElement;
  readonly handle: HTMLElement;
  readonly pointer: (name: string, clientX: number) => void;
  readonly key: (key: string) => void;
  readonly remove: () => void;
}

const stageOf = (frameWidth: number, windowWidth: number): Stage => {
  const shell = document.createElement("div");
  const box = document.createElement("div");
  const handle = document.createElement("div");
  shell.dataset.slot = "shell-window";
  box.dataset.slot = "sidebar-frame";
  box.append(handle);
  shell.append(box);
  document.body.append(shell);
  Object.defineProperty(shell, "clientWidth", { value: windowWidth });
  box.getBoundingClientRect = () => new DOMRect(52, 0, frameWidth, 800);

  return {
    frame: box,
    handle,
    pointer: (name, clientX) => {
      handle.dispatchEvent(
        new PointerEvent(name, {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          clientX,
        })
      );
    },
    key: (key) => {
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true })
      );
    },
    remove: () => {
      shell.remove();
    },
  };
};

const shownWidth = (element: HTMLElement): string =>
  element.style.getPropertyValue("--sidebar-width");

describe("the thread list's edge", () => {
  it.effect(
    "follows a drag within bounds, hides the list past half its least width, and hands over each width once let go",
    () =>
      Effect.gen(function* () {
        const stage = stageOf(256, 1200);
        const seen = yield* Stream.runCollect(
          sidebarResizes(stage.handle).pipe(Stream.take(5))
        ).pipe(Effect.forkChild);

        yield* Effect.yieldNow;
        stage.pointer("pointerdown", 300);
        stage.pointer("pointerup", 300);
        stage.pointer("pointerdown", 300);
        stage.pointer("pointermove", 350);
        const followed = shownWidth(stage.frame);
        stage.pointer("pointerup", 350);
        stage.pointer("lostpointercapture", 350);
        stage.pointer("pointerdown", 300);
        stage.pointer("pointermove", 2000);
        stage.pointer("pointerup", 2000);
        stage.pointer("pointerdown", 300);
        stage.pointer("pointermove", 200);
        const shortBeforeHiding = stage.frame.dataset.hiding !== undefined;
        stage.pointer("pointermove", 100);
        const hiding = stage.frame.dataset.hiding !== undefined;
        const leastShown = shownWidth(stage.frame);
        stage.pointer("pointerup", 100);
        const afterHiding = shownWidth(stage.frame);
        const stillHiding = stage.frame.dataset.hiding !== undefined;
        stage.key("ArrowRight");
        stage.key("Enter");
        stage.key("ArrowLeft");

        const resized = yield* Fiber.join(seen);
        stage.remove();

        assert.strictEqual(followed, "306px");
        assert.isFalse(shortBeforeHiding);
        assert.isTrue(hiding);
        assert.strictEqual(leastShown, "208px");
        assert.strictEqual(afterHiding, "256px");
        assert.isFalse(stillHiding);
        assert.deepStrictEqual(resized, [
          { width: 306, hidden: false },
          { width: 1200 - 320, hidden: false },
          { width: 208, hidden: true },
          { width: 288, hidden: false },
          { width: 224, hidden: false },
        ]);
      })
  );

  it.effect("measures a width in the page's font scale", () =>
    Effect.gen(function* () {
      const root = document.documentElement;
      root.style.setProperty("--font-scale", "1.25");
      const stage = stageOf(320, 1600);
      const seen = yield* Stream.runCollect(
        sidebarResizes(stage.handle).pipe(Stream.take(1))
      ).pipe(Effect.forkChild);

      yield* Effect.yieldNow;
      stage.pointer("pointerdown", 400);
      stage.pointer("pointermove", 450);
      const followed = shownWidth(stage.frame);
      stage.pointer("pointerup", 450);

      const resized = yield* Fiber.join(seen);
      stage.remove();
      root.style.removeProperty("--font-scale");

      assert.strictEqual(followed, "296px");
      assert.deepStrictEqual(resized, [{ width: 296, hidden: false }]);
    })
  );

  it.effect("names its separator and hands what a drag left to the shell", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadListEdge, {});

      s.expectMount(SidebarResize())
        .expect(separator)
        .toHaveAttribute("tabindex", "0")
        .mounted(SidebarResize(), { width: 300, hidden: false })
        .emitted(ThreadListEdgeEvents.Resized({ width: 300, hidden: false }));
    })
  );
});

describe("saving the thread list's width and visibility", () => {
  it.effect(
    "saves the width a drag leaves within the setting's bounds, and hides the list when the drag says so",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps());
        s.loaded("sidebar", viewOf(SIDEBAR));
        const edge = (width: number, hidden: boolean) =>
          s.childEmit(
            ThreadListEdge,
            "thread-list-edge",
            ThreadListEdgeEvents.Resized({ width, hidden })
          );

        edge(333.4, false).expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarWidth: 333 },
        });
        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          sidebarWidth: 333,
        });

        edge(9000, false).expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarWidth: MAX_SIDEBAR_WIDTH },
        });
        s.resolve(SaveClientSettings, DEFAULT_SETTINGS);

        edge(208, true).expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarHidden: true },
        });
        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          sidebarHidden: true,
        });
      })
  );

  it.effect(
    "toggles the list with Mod+B, wherever focus is, but not behind a dialog",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps());

        s.loaded("sidebar", viewOf(SIDEBAR))
          .fireDocument("keydown", modB)
          .expectDefaultPrevented()
          .expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarHidden: true },
        });
        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          sidebarHidden: true,
        })
          .props(shellProps({ sidebarHidden: true }))
          .fireDocument("keydown", { ...modB, meta: true, ctrl: false })
          .expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarHidden: false },
        });
        s.resolve(SaveClientSettings, DEFAULT_SETTINGS)
          .fireDocument("keydown", press("b", "KeyB", true))
          .expectIgnored();
      })
  );

  it("gives Mod+B to the shell alone and names it in the keyboard list", () => {
    assert.deepStrictEqual(
      [
        Option.map(pressedKey("shell", modB), (key) => key.id),
        Option.map(pressedKey("composer", modB), (key) => key.id),
        Option.map(pressedKey("panel", modB), (key) => key.id),
        Option.map(pressedKey("app", modB), (key) => key.id),
      ],
      [Option.some("thread-list"), Option.none(), Option.none(), Option.none()]
    );
    assert.deepStrictEqual(
      [keyTextOf("thread-list", true), keyTextOf("thread-list", false)],
      [Option.some("Cmd+B"), Option.some("Ctrl+B")]
    );
  });

  it.effect(
    "hides a hidden list from a desktop and offers it back, and keeps it in the phone's drawer",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps({ sidebarHidden: true })
        );

        s.loaded("sidebar", viewOf(SIDEBAR))
          .expect(frame)
          .toHaveAttribute("data-hidden", "true")
          .expect(frame)
          .toHaveAttribute("class", hasClass("md:hidden"))
          .expect(frame)
          .toHaveAttribute("class", lacksClass("hidden"));
        assert.lengthOf(Scene.children(s.view, ThreadListEdge), 0);
        s.click(HtmlLocator.role("button", { name: "Open menu" }))
          .expect(Locator.inside(slot("drawer"), listAside))
          .toExist()
          .click(HtmlLocator.role("button", { name: "Show the thread list" }))
          .expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarHidden: false },
        });
        s.resolve(SaveClientSettings, DEFAULT_SETTINGS)
          .props(shellProps())
          .expect(frame)
          .toHaveAttribute("data-hidden", "false")
          .expect(frame)
          .toHaveAttribute("class", lacksClass("md:hidden"))
          .expect(HtmlLocator.role("button", { name: "Hide the thread list" }))
          .toExist();
        assert.lengthOf(Scene.children(s.view, ThreadListEdge), 1);
      })
  );

  it.effect("says so when this browser cannot save the list's state", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps());
      const alert = Locator.text(
        "This browser could not save the thread list's width or whether it shows."
      );

      s.loaded("sidebar", viewOf(SIDEBAR))
        .fireDocument("keydown", modB)
        .fail(SaveClientSettings, new SettingsNotSaved({ reason: "storage" }))
        .expect(alert)
        .toExist()
        .fireDocument("keydown", modB)
        .resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          sidebarHidden: true,
        })
        .expect(alert)
        .toBeAbsent();
    })
  );
});

describe("the app's copy of the client settings", () => {
  it.effect("hears every saved change, whichever view saved it", () =>
    Effect.gen(function* () {
      const settings = yield* ClientSettings;
      const heard = yield* Stream.runCollect(
        clientSettingsChanges.stream.pipe(Stream.take(2))
      ).pipe(Effect.forkChild);

      yield* Effect.yieldNow;
      yield* settings.update({ panelWidth: 612 });
      yield* settings.update({ sidebarWidth: 320, sidebarHidden: true });

      assert.deepStrictEqual(yield* Fiber.join(heard), [
        AppMessage.ChangedClientSettings({
          settings: { ...DEFAULT_SETTINGS, panelWidth: 612 },
        }),
        AppMessage.ChangedClientSettings({
          settings: {
            ...DEFAULT_SETTINGS,
            panelWidth: 612,
            sidebarWidth: 320,
            sidebarHidden: true,
          },
        }),
      ]);
    }).pipe(Effect.provide(ClientSettings.layerTest))
  );

  it("puts the saved list width on the page before either list draws", () => {
    const root = document.createElement("html");

    applyClientSettings(root, { ...DEFAULT_SETTINGS, sidebarWidth: 320 });

    assert.strictEqual(root.style.getPropertyValue("--sidebar-width"), "320px");
  });
});

const reached = (state: "connecting" | "offline") =>
  AppMessage.ChangedConnections({
    brains: [
      {
        brainId: BRAIN_A,
        name: "Attic",
        url: "https://attic.example",
        state,
        problem:
          state === "offline" ? Option.some("unreachable") : Option.none(),
        mount: 0,
      },
    ],
  });

describe("the cached thread list", () => {
  it.effect(
    "draws at the saved width and visibility while the brain is reached, follows a change the app hears, and shows a hidden list once the brain is known offline",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(App, {});
        s.resolve(LoadClient, {
          path: formatRoute(HOME),
          activeBrainId: Option.some(BRAIN_A),
          pairedBrains: 1,
          pageAddress: Option.none(),
          settings: { ...DEFAULT_SETTINGS, sidebarHidden: true },
        })
          .givenChild(ShellCacheOwner, "shell-cache", {
            shells: [cachedOf(BRAIN_A)],
          })
          .expect(slot("brain-offline"))
          .toHaveAttribute("data-cached", "true")
          .expect(listAside)
          .toHaveAttribute("data-hidden", "true")
          .expect(listAside)
          .toHaveAttribute("class", hasClass("md:hidden"))
          .expect(listAside)
          .toHaveAttribute("class", hasClass(WIDTH_RULE))
          .resolve(ConnectBrains, Component.noop)
          .subscription("connections", reached("connecting"))
          .expect(listAside)
          .toHaveAttribute("data-hidden", "true")
          .subscription(
            "client-settings",
            AppMessage.ChangedClientSettings({ settings: DEFAULT_SETTINGS })
          )
          .expect(listAside)
          .toHaveAttribute("data-hidden", "false")
          .expect(listAside)
          .toHaveAttribute("class", lacksClass("md:hidden"))
          .subscription(
            "client-settings",
            AppMessage.ChangedClientSettings({
              settings: { ...DEFAULT_SETTINGS, sidebarHidden: true },
            })
          )
          .expect(listAside)
          .toHaveAttribute("data-hidden", "true")
          .subscription("connections", reached("offline"))
          .expect(Locator.text("Attic · Read only"))
          .toExist()
          .expect(listAside)
          .toHaveAttribute("data-hidden", "false")
          .expect(listAside)
          .toHaveAttribute("class", lacksClass("md:hidden"))
          .expect(listAside)
          .toHaveAttribute("class", hasClass(WIDTH_RULE));
      })
  );

  it.effect(
    "draws the live shell's cached rows in the same frame the live rows take over",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps({ sidebarHidden: true })
        );

        s.keepPending("sidebar")
          .shared(CachedShells, [cachedOf(BRAIN_A)])
          .expect(slot("shell-catching-up"))
          .toExist()
          .expect(frame)
          .toHaveAttribute("data-hidden", "true")
          .expect(frame)
          .toHaveAttribute("class", hasClass(WIDTH_RULE))
          .props(shellProps())
          .expect(frame)
          .toHaveAttribute("data-hidden", "false")
          .expect(frame)
          .toHaveAttribute("class", hasClass(WIDTH_RULE));
      })
  );
});
