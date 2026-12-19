import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { afterEach, assert, describe, it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  applyClientSettings,
  DEFAULT_SETTINGS,
  KEY_BINDINGS_ATTRIBUTE,
} from "../src/domain/ClientSettings.ts";
import type { KeyOverrides, Settings } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import { actionItemsOf } from "../src/features/palette/PaletteItems.ts";
import {
  conflictsOf,
  PLAIN_KEY_TEXT,
  recordedChord,
  recordedOverrides,
  withBinding,
  withoutBinding,
} from "../src/features/shell/KeyBindings.ts";
import {
  scratchShortcutHint,
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import {
  boundThreadKeys,
  isKeyPressed,
  KEY_RECORDING_ATTRIBUTE,
  keyTextIn,
  pressedKey,
  pressedKeyIn,
  THREAD_KEYS,
  threadKeyRowOf,
} from "../src/features/shell/ThreadKeys.ts";
import type { ThreadKeyRow } from "../src/features/shell/ThreadKeys.ts";
import {
  HeroViewNoDeps,
  START_WITHOUT_PROJECT,
} from "../src/features/thread/HeroView.ts";
import {
  PanelResize,
  PanelTabNavigation,
  SidePanelEvents,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import { AT, BRAIN_A, THREAD, viewOf } from "./Fixtures.ts";

const press = (
  key: string,
  code: string,
  fields: {
    readonly ctrl?: boolean;
    readonly meta?: boolean;
    readonly shift?: boolean;
    readonly alt?: boolean;
    readonly modal?: boolean;
  } = {}
) => ({
  key,
  code,
  ctrl: fields.ctrl ?? false,
  meta: fields.meta ?? false,
  shift: fields.shift ?? false,
  alt: fields.alt ?? false,
  composing: false,
  repeat: false,
  editable: false,
  selectionStart: null,
  selectionEnd: null,
  defaultPrevented: false,
  timeStamp: 0,
  modal: fields.modal ?? false,
});

const ALT_N = { mod: false, alt: true, shift: false, code: "KeyN" } as const;

const MOD_K = { mod: true, alt: false, shift: false, code: "KeyK" } as const;

const altN = press("n", "KeyN", { alt: true });

const defaultNext = press("}", "BracketRight", { ctrl: true, shift: true });

const footerLinks = Locator.attr("data-slot", "footer-link");

const rowOf = (id: ThreadKeyRow["id"]): ThreadKeyRow =>
  Option.getOrThrow(threadKeyRowOf(id));

describe("resolving key bindings", () => {
  it("replaces a default with an override", () => {
    const table = boundThreadKeys({ "next-thread": ALT_N });

    assert.deepStrictEqual(
      [
        pressedKeyIn(table, "shell", altN),
        pressedKeyIn(table, "shell", defaultNext),
        pressedKeyIn(boundThreadKeys({}), "shell", altN),
        keyTextIn(table, "next-thread", true),
        keyTextIn(table, "next-thread", false),
      ],
      [
        Option.some({ id: "next-thread", index: 0 }),
        Option.none(),
        Option.none(),
        Option.some("Option+N"),
        Option.some("Alt+N"),
      ]
    );
  });

  it("moves every numbered row when the numbered key is rebound", () => {
    const table = boundThreadKeys({
      "numbered-thread": { mod: true, alt: true, shift: false, code: "Digit4" },
    });

    assert.deepStrictEqual(
      [
        pressedKeyIn(
          table,
          "shell",
          press("7", "Digit7", { ctrl: true, alt: true })
        ),
        pressedKeyIn(table, "shell", press("7", "Digit7", { ctrl: true })),
        keyTextIn(table, "numbered-thread", false),
      ],
      [
        Option.some({ id: "numbered-thread", index: 6 }),
        Option.none(),
        Option.some("Ctrl+Alt+1 to 9"),
      ]
    );
  });

  it("reports a chord used twice as a conflict on both rows", () => {
    const table = boundThreadKeys({ "thread-list": MOD_K });

    assert.deepStrictEqual(
      [
        conflictsOf<ThreadKeyRow>(table, "thread-list").map((row) => row.id),
        conflictsOf<ThreadKeyRow>(table, "command-palette").map(
          (row) => row.id
        ),
        THREAD_KEYS.flatMap((row) =>
          conflictsOf<ThreadKeyRow>(boundThreadKeys({}), row.id).map(
            (other) => `${row.id}=${other.id}`
          )
        ),
      ],
      [["command-palette"], ["thread-list"], []]
    );
  });

  it("removes an unassigned shortcut and restores it on reset", () => {
    const unassigned = withBinding({}, "scratch", "unassigned");
    const scratch = press("j", "KeyJ", { meta: true });

    assert.deepStrictEqual(
      [
        pressedKeyIn(boundThreadKeys(unassigned), "app", scratch),
        keyTextIn(boundThreadKeys(unassigned), "scratch", true),
        withoutBinding(unassigned, "scratch"),
        pressedKeyIn(
          boundThreadKeys(withoutBinding(unassigned, "scratch")),
          "app",
          scratch
        ),
      ],
      [
        Option.none(),
        Option.none(),
        {},
        Option.some({ id: "scratch", index: 0 }),
      ]
    );
  });

  it("keeps no override when the recorded keys are the default", () => {
    assert.deepStrictEqual(
      [
        recordedOverrides({ "next-thread": ALT_N }, rowOf("next-thread"), {
          mod: true,
          alt: false,
          shift: true,
          code: "BracketRight",
        }),
        recordedOverrides({}, rowOf("numbered-thread"), {
          mod: true,
          alt: false,
          shift: false,
          code: "Digit5",
        }),
        recordedOverrides({}, rowOf("next-thread"), ALT_N),
      ],
      [{}, {}, { "next-thread": ALT_N }]
    );
  });

  it("records a chord, waits through modifiers and refuses keys that type", () => {
    assert.deepStrictEqual(
      [
        recordedChord("single", press("Alt", "AltLeft", { alt: true })),
        recordedChord("single", altN),
        recordedChord("single", press("n", "KeyN")),
        recordedChord("single", press("n", "KeyN", { shift: true })),
        recordedChord("single", press("F2", "F2")),
        Option.map(
          recordedChord("digits", press("n", "KeyN", { ctrl: true })),
          Result.isFailure
        ),
        Option.map(
          recordedChord(
            "single",
            press("n", "KeyN", { ctrl: true, meta: true })
          ),
          Result.isFailure
        ),
      ],
      [
        Option.none(),
        Option.some(Result.succeed(ALT_N)),
        Option.some(Result.fail(PLAIN_KEY_TEXT)),
        Option.some(Result.fail(PLAIN_KEY_TEXT)),
        Option.some(
          Result.succeed({ mod: false, alt: false, shift: false, code: "F2" })
        ),
        Option.some(true),
        Option.some(true),
      ]
    );
  });
});

describe("the page's bindings", () => {
  afterEach(() => {
    globalThis.document.documentElement.removeAttribute(KEY_BINDINGS_ATTRIBUTE);
  });

  it("reach the keys read from the page, including those once handled outside the table", () => {
    const outside = [
      "close-panel-tab",
      "reopen-panel-tab",
      "toggle-side-panel",
      "maximise-side-panel",
      "send-queued-now",
      "toggle-terminal",
      "stash-prompt",
    ] as const;

    assert.deepStrictEqual(
      outside.map((id) => Option.map(threadKeyRowOf(id), (row) => row.scope)),
      [
        Option.some("panel"),
        Option.some("panel"),
        Option.some("panel"),
        Option.some("panel"),
        Option.some("queue"),
        Option.some("terminal"),
        Option.some("composer-field"),
      ]
    );

    const before = [
      pressedKey("panel", press("w", "KeyW", { ctrl: true })),
      isKeyPressed("stash-prompt", press("s", "KeyS", { meta: true })),
    ];

    applyClientSettings(globalThis.document.documentElement, {
      ...DEFAULT_SETTINGS,
      keyBindings: {
        "close-panel-tab": { mod: true, alt: true, shift: false, code: "KeyW" },
        "stash-prompt": "unassigned",
      },
    });

    assert.deepStrictEqual(
      [
        ...before,
        pressedKey("panel", press("w", "KeyW", { ctrl: true })),
        pressedKey("panel", press("w", "KeyW", { ctrl: true, alt: true })),
        isKeyPressed("stash-prompt", press("s", "KeyS", { meta: true })),
      ],
      [
        Option.some({ id: "close-panel-tab", index: 0 }),
        true,
        Option.none(),
        Option.some({ id: "close-panel-tab", index: 0 }),
        false,
      ]
    );

    applyClientSettings(globalThis.document.documentElement, DEFAULT_SETTINGS);

    assert.isFalse(
      globalThis.document.documentElement.hasAttribute(KEY_BINDINGS_ATTRIBUTE)
    );
  });

  it.effect(
    "leaves out the key of an unassigned shortcut wherever it is hinted",
    () =>
      Effect.gen(function* () {
        const unassigned: Settings = {
          ...DEFAULT_SETTINGS,
          keyBindings: {
            scratch: "unassigned",
            "file-picker": "unassigned",
            "content-search": "unassigned",
          },
        };

        applyClientSettings(globalThis.document.documentElement, unassigned);

        const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)";
        const hints = Object.fromEntries(
          actionItemsOf({
            brainId: BRAIN_A,
            brains: [],
            sidebar: Option.none(),
            earlier: [],
            activeProject: Option.none(),
            openThread: Option.some(THREAD),
            theme: "dark",
            apple: true,
          }).map((item) => [item.key, item.hint])
        );
        const shell = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps(unassigned)
        );
        const hero = yield* HtmlScene.make(HeroViewNoDeps, {
          brainId: BRAIN_A,
          projectId: PROJECT,
          projectTitle: "Garden",
          projects: [],
          canStartScratch: true,
          scratchShortcut: scratchShortcutHint(mac),
          sendShortcut: "enter",
        });

        assert.deepStrictEqual(
          [
            scratchShortcutHint(mac),
            hints["action:scratch"],
            hints["action:files"],
            hints["action:contents"],
          ],
          [Option.none(), Option.none(), Option.none(), Option.none()]
        );
        shell
          .loaded("sidebar", viewOf(SIDEBAR))
          .expect(Locator.inside(footerLinks, Locator.tag("kbd")))
          .toHaveCount(0)
          .expect(Locator.text("Scratch", { exact: true }))
          .toExist();
        hero
          .expect(HtmlLocator.role("button", { name: START_WITHOUT_PROJECT }))
          .toHaveAttribute("title", "Start a scratch thread");
      })
  );

  it.effect("maximises and hides the side panel from the keyboard", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SidePanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        root: Option.none(),
        initial: "work",
        terminal: true,
        changes: true,
        goal: true,
        keys: "page",
        escapeHeld: false,
        hasComposer: true,
      });

      s.expectMount(PanelResize())
        .expectMount(PanelTabNavigation())
        .fireDocument("keydown", {
          key: "e",
          code: "KeyE",
          ctrl: true,
          alt: true,
        })
        .emitted(
          SidePanelEvents.Changed({
            panel: "work",
            maximised: true,
            open: true,
            terminal: false,
          })
        )
        .fireDocument("keydown", {
          key: "b",
          code: "KeyB",
          meta: true,
          alt: true,
        })
        .emitted(
          SidePanelEvents.Changed({
            panel: "none",
            maximised: false,
            open: false,
            terminal: false,
          })
        )
        .fireDocument("keydown", {
          key: "b",
          code: "KeyB",
          meta: true,
          alt: true,
        })
        .emitted(
          SidePanelEvents.Changed({
            panel: "work",
            maximised: false,
            open: true,
            terminal: false,
          })
        )
        .expectMount(PanelResize())
        .expectMount(PanelTabNavigation());
    })
  );
});

const NORTH = ThreadId.make("thread-north");

const PROJECT = ProjectId.make("project-garden");

const threadRow = (threadId: ThreadId, title: string): ThreadRow => ({
  threadId,
  title: Option.some(title),
  model: Option.none(),
  relation: Option.none(),
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  resting: false,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
});

const gardenRow: ProjectRow = {
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.some(threadRow(THREAD, "Garden")),
  managed: [threadRow(NORTH, "North bed")],
  topLevel: [],
  liveCount: 1,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
};

const SIDEBAR: ShellSidebar = {
  projects: [],
  threads: [],
  requests: [],
  goals: [],
  visits: [],
  rows: [gardenRow],
  needsYouCount: 0,
};

const shellProps = (clientSettings: Settings) =>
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
    route: Route.Thread({
      brainId: BRAIN_A,
      threadId: THREAD,
      approvalId: Option.none(),
    }),
    panel: "none",
    overlay: "none",
    clientSettings,
    brainUrl: "https://attic.example",
  }) as const;

describe("the shell", () => {
  it.effect(
    "moves to the next thread on a rebound key and not on the old one",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps({
            ...DEFAULT_SETTINGS,
            keyBindings: { "next-thread": ALT_N },
          })
        );
        s.loaded("sidebar", viewOf(SIDEBAR));

        s.fireDocument("keydown", defaultNext)
          .expectIgnored()
          .fireDocument("keydown", altN)
          .expectDefaultPrevented()
          .emitted(
            ShellFrameEvents.Navigate({
              path: formatRoute(
                Route.Thread({
                  brainId: BRAIN_A,
                  threadId: NORTH,
                  approvalId: Option.none(),
                })
              ),
            })
          );
      })
  );
});

const settingsProps = (keyBindings: KeyOverrides) => ({
  brainId: BRAIN_A,
  brainUrl: "https://attic.example",
  brainName: "Attic",
  clientSettings: { ...DEFAULT_SETTINGS, keyBindings },
});

const openKeys = (keyBindings: KeyOverrides) =>
  Effect.map(
    HtmlScene.make(SettingsPageNoDeps, settingsProps(keyBindings)),
    (s) => s.keepPending("settings").keepPending("executor")
  );

const button = (name: string) => HtmlLocator.role("button", { name });

const keyRow = (id: string) => Locator.attr("data-key-id", id);

const savedPatch = (s: {
  readonly pending: ReadonlyArray<{
    readonly command: { readonly args: unknown };
  }>;
}) => s.pending.at(-1)?.command.args;

describe("the Keyboard section", () => {
  it.effect(
    "records new keys for a shortcut and saves them in this browser",
    () =>
      Effect.gen(function* () {
        const s = yield* openKeys({});

        s.click(button("Record new keys for Next thread in the list"))
          .expect(keyRow("next-thread"))
          .toHaveText(/Press the new keys/u)
          .fireDocument("keydown", press("Shift", "ShiftLeft", { shift: true }))
          .expectIgnored()
          .fireDocument("keydown", press("n", "KeyN"))
          .expectDefaultPrevented()
          .expect(keyRow("next-thread"))
          .toHaveText(/Hold Ctrl, Cmd or Alt/u)
          .fireDocument("keydown", altN)
          .expectExact(SaveClientSettings);

        assert.deepStrictEqual(savedPatch(s), {
          patch: { keyBindings: { "next-thread": ALT_N } },
        });

        s.resolve(SaveClientSettings, DEFAULT_SETTINGS)
          .expect(keyRow("next-thread"))
          .toHaveText(/Ctrl\+Shift\+\]/u);
      })
  );

  it.effect(
    "marks the row it records so the page's other shortcuts stand aside",
    () =>
      Effect.gen(function* () {
        const s = yield* openKeys({});

        s.expect(Locator.attr(KEY_RECORDING_ATTRIBUTE))
          .toHaveCount(0)
          .click(
            button(
              "Record new keys for Search the contents of the thread's folder"
            )
          )
          .expect(
            Locator.and(
              keyRow("content-search"),
              Locator.attr(KEY_RECORDING_ATTRIBUTE, "true")
            )
          )
          .toExist()
          .fireDocument("keydown", press("Escape", "Escape"))
          .expect(Locator.attr(KEY_RECORDING_ATTRIBUTE))
          .toHaveCount(0);
      })
  );

  it.effect("stops recording on Escape without saving", () =>
    Effect.gen(function* () {
      const s = yield* openKeys({});

      s.click(button("Record new keys for Show or hide the thread list"))
        .fireDocument("keydown", press("Escape", "Escape"))
        .expect(keyRow("thread-list"))
        .toHaveText(/Ctrl\+B/u)
        .expect(button("Record new keys for Show or hide the thread list"))
        .toExist();

      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect(
    "names the rows that share keys, and unassigns and resets a row",
    () =>
      Effect.gen(function* () {
        const s = yield* openKeys({ "thread-list": MOD_K });

        s.expect(keyRow("thread-list"))
          .toHaveText(/Same keys as: Search threads and actions\./u)
          .expect(keyRow("command-palette"))
          .toHaveText(/Same keys as: Show or hide the thread list\./u)
          .expect(keyRow("close-panel-tab"))
          .toHaveText(/A browser may keep these keys/u)
          .click(button("Unassign the keys for Search threads and actions"))
          .expectExact(SaveClientSettings);

        assert.deepStrictEqual(savedPatch(s), {
          patch: {
            keyBindings: {
              "thread-list": MOD_K,
              "command-palette": "unassigned",
            },
          },
        });

        s.resolve(SaveClientSettings, DEFAULT_SETTINGS)
          .click(button("Reset the keys for Show or hide the thread list"))
          .expectExact(SaveClientSettings);

        assert.deepStrictEqual(savedPatch(s), { patch: { keyBindings: {} } });

        s.resolve(SaveClientSettings, DEFAULT_SETTINGS);
      })
  );

  it.effect("shows an unassigned shortcut as unassigned", () =>
    Effect.gen(function* () {
      const s = yield* openKeys({ scratch: "unassigned" });

      s.expect(keyRow("scratch"))
        .toHaveText(/Unassigned/u)
        .expect(button("Unassign the keys for Show or hide the scratch thread"))
        .toBeAbsent()
        .expect(button("Reset all shortcuts"))
        .toExist();
    })
  );
});
