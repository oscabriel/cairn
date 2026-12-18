import { RequestId } from "@cairn/domain/Ports";
import type { PermissionMode } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Latch, Layer, Option, Queue, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  CLIENT_SETTINGS_KEY,
  ClientSettings,
  DEFAULT_SETTINGS,
} from "../src/domain/ClientSettings.ts";
import type {
  FollowUpBehaviour,
  SendShortcut,
} from "../src/domain/ClientSettings.ts";
import {
  keyboardAfterResize,
  keyboardAtMount,
  watchViewport,
} from "../src/domain/SoftwareKeyboard.ts";
import { modesOffered, PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerEvents,
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
  sendKey,
} from "../src/features/thread/Composer.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  ClearDraft,
  MintId,
  SaveClientSettings,
} from "../src/queries/ClientCommands.ts";
import {
  BRAIN_A,
  brainSettings,
  RECEIPT,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

class FakeViewport extends EventTarget {
  width = 390;
  height = 844;
  scale = 1;
  readonly listening = Latch.makeUnsafe(false);

  override addEventListener(
    ...listener: Parameters<EventTarget["addEventListener"]>
  ): void {
    super.addEventListener(...listener);
    this.listening.openUnsafe();
  }

  resizeTo(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.dispatchEvent(new Event("resize"));
  }
}

const enter = {
  key: "Enter",
  code: "Enter",
  shift: false,
  ctrl: false,
  meta: false,
  composing: false,
} as const;

const softEnter = { ...enter, code: "" } as const;

const modEnter = { ...enter, ctrl: true } as const;

const cmdEnter = { ...enter, meta: true } as const;

const keysFor = (
  fields: {
    readonly shortcut?: SendShortcut;
    readonly followUp?: FollowUpBehaviour;
    readonly working?: boolean;
    readonly keyboardOpen?: boolean;
    readonly draft?: string;
    readonly empty?: boolean;
  } = {}
) =>
  sendKey({
    shortcut: fields.shortcut ?? "enter",
    followUp: fields.followUp ?? "queue",
    working: fields.working ?? false,
    keyboardOpen: fields.keyboardOpen ?? false,
    draft: fields.draft ?? "Water the beds",
    empty: fields.empty ?? false,
  });

const targetOf = (
  mode: PermissionMode,
  working: boolean,
  modes: ReadonlyArray<PermissionMode> = PICKABLE_MODES
) =>
  ComposerTarget.Thread({
    threadId: THREAD,
    model: Option.some(SONNET),
    permissions: { mode, allow: [] },
    modes,
    working,
    stopRequested: false,
  });

const composerProps = (
  target: ComposerTarget,
  followUp: FollowUpBehaviour = "queue"
) =>
  ({
    brainId: BRAIN_A,
    target,
    sendShortcut: "enter",
    followUp,
    workspaceLabel: "Project checkout",
    placeholder: "Write to this thread",
    history: [],
  }) as const;

const outboxOf = (
  requestId: string,
  text: string,
  steer: boolean,
  state: "sending" | "accepted"
) => ComposerEvents.Outbox({ requestId, text, attachments: [], steer, state });

const accepted = (requestId: string) => ({
  accepted: true,
  requestId: RequestId.make(requestId),
});

const message = HtmlLocator.role("textbox", { name: "Message" });

const send = HtmlLocator.role("button", { name: "Send" });

const modeItems = Locator.attr("role", "menuitem");

const descriptions = Locator.attr("data-slot", "mode-description");

const multiline = (draft: string) =>
  keysFor({ shortcut: "mod-enter-multiline", draft });

const group = (name: string) => HtmlLocator.role("group", { name });

describe("the send key", () => {
  it("leaves a software keyboard's Return to break the line", () => {
    assert.deepStrictEqual(
      [
        keysFor()(softEnter)?._tag,
        keysFor({ keyboardOpen: true })(enter)?._tag,
        keysFor()(enter)?._tag,
        keysFor({ keyboardOpen: true })(cmdEnter)?._tag,
      ],
      [undefined, undefined, "PressedSend", "PressedSend"]
    );
  });

  it("needs Ctrl or Cmd once a message has several lines in the multi-line mode", () => {
    assert.deepStrictEqual(
      [
        multiline("Water the beds")(enter)?._tag,
        multiline("Water the beds\nthen mulch")(enter)?._tag,
        multiline("Water the beds\nthen mulch")(modEnter)?._tag,
        multiline("Water the beds\nthen mulch")(cmdEnter)?._tag,
      ],
      ["PressedSend", undefined, "PressedSend", "PressedSend"]
    );
  });

  it("steers with the plain key and queues with Ctrl or Cmd when steering is the follow-up", () => {
    const steering = keysFor({ followUp: "steer", working: true });
    const queueing = keysFor({ followUp: "queue", working: true });

    assert.deepStrictEqual(
      [
        steering(enter)?._tag,
        steering(modEnter)?._tag,
        queueing(enter)?._tag,
        queueing(modEnter)?._tag,
        keysFor({ followUp: "steer" })(enter)?._tag,
      ],
      [
        "PressedSteer",
        "PressedSend",
        "PressedSend",
        "PressedSteer",
        "PressedSend",
      ]
    );
  });

  it("leaves Ctrl or Cmd+Shift+Enter to the queue from an empty composer, and takes it to steer a draft when sending needs Ctrl or Cmd", () => {
    const modShiftEnter = { ...modEnter, shift: true };
    const draftOf = (shortcut: SendShortcut, draft: string, empty: boolean) =>
      keysFor({ shortcut, working: true, draft, empty })(modShiftEnter)?._tag;

    assert.deepStrictEqual(
      [
        draftOf("mod-enter", "", true),
        draftOf("mod-enter", "Water the beds", false),
        draftOf("mod-enter", "", false),
        draftOf("enter", "", true),
        draftOf("enter", "Water the beds", false),
      ],
      [undefined, "PressedSteer", "PressedSteer", undefined, undefined]
    );
  });
});

describe("the composer on a phone", () => {
  it.effect(
    "breaks the line on Return while the keyboard is open and sends from the button",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(targetOf("full-access", false))
        );
        s.loaded("settings", viewOf(brainSettings()));

        s.subscription(
          "software-keyboard",
          ComposerMessage.ChangedKeyboard({ open: true })
        )
          .type(message, "Water the beds")
          .fire(message, "keydown", enter)
          .expectIgnored()
          .expect(Locator.attr("id", `composer-hint-${THREAD}`))
          .toHaveText("Return breaks the line; the Send button sends")
          .click(send)
          .expectExact(MintId)
          .resolve(MintId, "msg-phone")
          .emitted(outboxOf("msg-phone", "Water the beds", false, "sending"))
          .expectExact(SubmitTurn)
          .resolve(SubmitTurn, accepted("msg-phone"))
          .emitted(
            outboxOf("msg-phone", "Water the beds", false, "accepted"),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .expectExact(ClearDraft)
          .resolve(ClearDraft, Component.noop);
      })
  );

  it.effect("listens for the software keyboard", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("full-access", false))
      );
      s.keepPending("settings");

      assert.include(s.subscriptions, "software-keyboard");
    })
  );

  it.effect("watches the visual viewport as a keyboard rises and falls", () =>
    Effect.gen(function* () {
      const viewport = new FakeViewport();
      const seen = yield* Queue.unbounded<boolean>();
      yield* Effect.forkChild(
        Stream.runForEach(
          watchViewport(viewport, { innerHeight: 844 }),
          (open) => Queue.offer(seen, open)
        )
      );
      yield* viewport.listening.await;
      const mounted = yield* Queue.take(seen);

      viewport.resizeTo(390, 500);
      const risen = yield* Queue.take(seen);

      viewport.resizeTo(390, 844);
      const fallen = yield* Queue.take(seen);

      const raised = new FakeViewport();
      raised.height = 500;
      const mountedOpen = yield* Stream.runHead(
        watchViewport(raised, { innerHeight: 844 })
      );

      assert.deepStrictEqual(
        [mounted, risen, fallen, mountedOpen],
        [false, true, false, Option.some(true)]
      );
    })
  );

  it("sees a keyboard rise when the visual viewport shrinks at the same width", () => {
    const tall = { width: 390, height: 844, scale: 1 };
    const short = { width: 390, height: 500, scale: 1 };
    const rotated = { width: 844, height: 390, scale: 1 };
    const mounted = keyboardAtMount(tall, 844);
    const risen = keyboardAfterResize(mounted, short, 844);
    const fallen = keyboardAfterResize(risen, tall, 844);

    assert.deepStrictEqual(
      [
        mounted.open,
        risen.open,
        fallen.open,
        keyboardAfterResize(mounted, rotated, 390).open,
        keyboardAtMount(short, 844).open,
      ],
      [false, true, false, false, true]
    );
  });
});

const SEND_ACTIONS = new Set(["Send", "Queue", "Steer", "Stop"]);

const sendActionsOf = (
  all: (locator: Locator.Locator) => ReadonlyArray<Locator.Node>
) => {
  const named = (locator: Locator.Locator) =>
    all(locator)
      .map(Locator.textOf)
      .filter((text) => SEND_ACTIONS.has(text));

  return {
    order: named(Locator.attr("data-slot", "button")),
    primary: named(
      Locator.and(
        Locator.attr("data-slot", "button"),
        Locator.className("bg-accent-fill")
      )
    ),
  };
};

describe("following up while a turn runs", () => {
  it.effect(
    "makes Steer the primary button beside Stop and steers on Enter when steering is the follow-up",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(targetOf("full-access", true), "steer")
        );
        s.loaded("settings", viewOf(brainSettings()));

        s.type(message, "Use the north bed instead")
          .expect(HtmlLocator.role("button", { name: /^Steer.*\(Enter\)$/u }))
          .toExist()
          .expect(
            HtmlLocator.role("button", {
              name: /^Queue.*\(Ctrl\+Enter or Cmd\+Enter\)$/u,
            })
          )
          .toExist()
          .expect(Locator.attr("id", `composer-hint-${THREAD}`))
          .toHaveText(
            "Enter steers now, Ctrl+Enter or Cmd+Enter queues for when this turn ends, Shift+Enter breaks the line"
          );

        assert.deepStrictEqual(
          sendActionsOf((locator) => s.all(locator)),
          {
            order: ["Queue", "Steer", "Stop"],
            primary: ["Steer"],
          }
        );

        s.fire(message, "keydown", enter)
          .expectExact(MintId)
          .resolve(MintId, "msg-steer")
          .emitted(
            outboxOf("msg-steer", "Use the north bed instead", true, "sending")
          )
          .expectExact(SubmitTurn);

        assert.nestedPropertyVal(s.pending[0]?.command.args, "mode", "steer");
        s.resolve(SubmitTurn, accepted("msg-steer"))
          .emitted(
            outboxOf(
              "msg-steer",
              "Use the north bed instead",
              true,
              "accepted"
            ),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .expectExact(ClearDraft)
          .resolve(ClearDraft, Component.noop);
      })
  );
});

describe("the permission menu", () => {
  it.effect("explains each mode it offers and leaves Auto out", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("approval-required", false))
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.fireDocument("keydown", {
        key: "A",
        code: "KeyA",
        ctrl: true,
        shift: true,
        editable: true,
      })
        .expectDefaultPrevented()
        .expect(modeItems)
        .toHaveCount(4)
        .expect(descriptions)
        .toHaveCount(4)
        .expect(Locator.attr("data-slot", "permission-menu"))
        .toHaveText(
          "Read onlyReads and searches run; edits, commands and other tools are refused, never asked.Ask firstReads run; edits, commands and other tools ask first.Accept editsReads and edits run; commands and other tools ask first.Full accessEvery tool runs without asking."
        )
        .expect(Locator.attr("data-menu-item", "auto"))
        .toBeAbsent();
    })
  );

  it.effect("sets the thread's permissions to the mode picked", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("approval-required", false))
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.childEmit(
        KitMenu,
        `mode:${THREAD}`,
        MenuEvents.Picked({ value: "full-access" })
      ).expectExact(CairnUi.SetPermissions);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          permissions: { mode: "full-access", allow: [] },
        },
      });
      s.resolve(CairnUi.SetPermissions, RECEIPT);
    })
  );

  it.effect("shows a thread's Auto without offering it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(
          targetOf("auto", false, [
            "read-only",
            "approval-required",
            "auto-accept-edits",
          ])
        )
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.expect(Locator.attr("data-slot", "permission-mode"))
        .toHaveAttributes({ "aria-label": "Permission mode: Auto" })
        .fireDocument("keydown", {
          key: "a",
          code: "KeyA",
          meta: true,
          shift: true,
        })
        .expect(modeItems)
        .toHaveCount(4)
        .expect(Locator.attr("data-slot", "permission-menu"))
        .toHaveText(
          /^AutoRuns as Accept edits.*Read only.*Ask first.*Accept edits/u
        )
        .expect(Locator.attr("data-menu-item", "auto"))
        .toHaveAttributes({ "aria-disabled": "true" })
        .expect(Locator.attr("data-menu-item", "full-access"))
        .toBeAbsent();
    })
  );

  it.effect("makes a thread read only from the menu, and widens it again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("approval-required", false))
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.childEmit(
        KitMenu,
        `mode:${THREAD}`,
        MenuEvents.Picked({ value: "read-only" })
      ).expectExact(CairnUi.SetPermissions);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          permissions: { mode: "read-only", allow: [] },
        },
      });
      s.resolve(CairnUi.SetPermissions, RECEIPT);

      const narrowed = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("read-only", false))
      );
      narrowed.loaded("settings", viewOf(brainSettings()));

      narrowed
        .expect(Locator.attr("data-slot", "permission-mode"))
        .toHaveAttributes({ "aria-label": "Permission mode: Read only" })
        .childEmit(
          KitMenu,
          `mode:${THREAD}`,
          MenuEvents.Picked({ value: "full-access" })
        )
        .expectExact(CairnUi.SetPermissions);

      assert.deepStrictEqual(narrowed.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          permissions: { mode: "full-access", allow: [] },
        },
      });
      narrowed.resolve(CairnUi.SetPermissions, RECEIPT);
    })
  );

  it.effect("offers an investigation only Read only", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(targetOf("read-only", false, ["read-only"]))
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.expect(Locator.attr("data-slot", "permission-mode"))
        .toHaveAttributes({ "aria-label": "Permission mode: Read only" })
        .fireDocument("keydown", {
          key: "A",
          code: "KeyA",
          ctrl: true,
          shift: true,
          editable: true,
        })
        .expect(modeItems)
        .toHaveCount(1)
        .expect(Locator.attr("data-slot", "permission-menu"))
        .toHaveText(
          "Read onlyReads and searches run; edits, commands and other tools are refused, never asked."
        );
    })
  );
});

const offeredTo = (fields: Parameters<typeof threadRecord>[0]) =>
  modesOffered(threadRecord({ modeCeiling: "full-access", ...fields }));

describe("the modes the menu offers", () => {
  it("offers a scratch thread only Read only and Full access, and its subagent every mode", () => {
    const workspace = { _tag: "ScratchDir", path: Option.none() } as const;

    assert.deepStrictEqual(
      {
        scratch: offeredTo({ workspace }),
        subagent: offeredTo({
          workspace,
          lineage: Option.some({
            parentThreadId: THREAD,
            rootThreadId: THREAD,
            relation: "subagent",
          }),
        }),
      },
      {
        scratch: ["read-only", "full-access"],
        subagent: PICKABLE_MODES,
      }
    );
  });

  it("offers a project thread each mode up to its ceiling", () => {
    assert.deepStrictEqual(
      [
        offeredTo({}),
        offeredTo({ modeCeiling: "auto-accept-edits" }),
        offeredTo({ modeCeiling: "read-only" }),
      ],
      [
        PICKABLE_MODES,
        ["read-only", "approval-required", "auto-accept-edits"],
        ["read-only"],
      ]
    );
  });
});

describe("send settings", () => {
  it.effect("offers three send modes and the follow-up, and saves a pick", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        brainId: BRAIN_A,
        brainUrl: "https://attic.example",
        brainName: "Attic",
        clientSettings: DEFAULT_SETTINGS,
      });
      const steering = { ...DEFAULT_SETTINGS, followUp: "steer" } as const;
      s.keepPending("settings").keepPending("executor");

      s.expect(group("Send with"))
        .toHaveText(
          /Enter.*Ctrl\/Cmd\+Enter when multi-line.*Ctrl\/Cmd\+Enter/u
        )
        .expect(group("While a turn runs"))
        .toHaveText(/Queue.*Steer/u)
        .click(HtmlLocator.role("button", { name: "Steer" }))
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { followUp: "steer" },
      });
      s.resolve(SaveClientSettings, steering);
    })
  );

  it.effect("keeps a browser's saved send shortcut and queues by default", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      yield* store.set(
        CLIENT_SETTINGS_KEY,
        JSON.stringify({ sendShortcut: "mod-enter", theme: "light" })
      );
      const settings = yield* (yield* ClientSettings).get;

      assert.deepStrictEqual(
        [settings.sendShortcut, settings.followUp, settings.theme],
        ["mod-enter", "queue", "light"]
      );
    }).pipe(
      Effect.provide(
        ClientSettings.layerNoDeps.pipe(
          Layer.provideMerge(KeyValueStore.layerMemory)
        )
      )
    )
  );
});
