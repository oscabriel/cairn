import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { overlayAfterScratchKey } from "../src/App.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ModelPickerMessage,
  ModelPickerNoDeps,
  NO_OPEN_REQUEST,
} from "../src/features/models/ModelPicker.ts";
import {
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import {
  keyTextOf,
  pressedKey,
  steppedThreadOf,
} from "../src/features/shell/ThreadKeys.ts";
import {
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import {
  AT,
  BRAIN_A,
  brainSettings,
  OPUS,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

const PROJECT = ProjectId.make("project-garden");

const NORTH = ThreadId.make("thread-north");

const SOUTH = ThreadId.make("thread-south");

const WEST = ThreadId.make("thread-west");

const EAST = ThreadId.make("thread-east");

const press = (
  key: string,
  code: string,
  fields: {
    readonly ctrl?: boolean;
    readonly meta?: boolean;
    readonly shift?: boolean;
    readonly modal?: boolean;
    readonly composing?: boolean;
  } = {}
) => ({
  key,
  code,
  ctrl: fields.ctrl ?? false,
  meta: fields.meta ?? false,
  shift: fields.shift ?? false,
  alt: false,
  composing: fields.composing ?? false,
  repeat: false,
  editable: false,
  selectionStart: null,
  selectionEnd: null,
  defaultPrevented: false,
  timeStamp: 0,
  modal: fields.modal ?? false,
});

const idle = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
} as const;

const threadRow = (
  threadId: ThreadId,
  title: string,
  resting: boolean
): ThreadRow => ({
  threadId,
  title: Option.some(title),
  model: Option.none(),
  relation: Option.none(),
  run: idle,
  resting,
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
  projectThread: Option.some(threadRow(THREAD, "Garden", false)),
  managed: [
    threadRow(NORTH, "North bed", false),
    threadRow(EAST, "East bed", true),
    threadRow(SOUTH, "South bed", false),
    threadRow(WEST, "West bed", false),
  ],
  topLevel: [],
  liveCount: 3,
  restingCount: 1,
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

const shellProps = (threadId: ThreadId) =>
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
      threadId,
      approvalId: Option.none(),
    }),
    panel: "none",
    overlay: "none",
    clientSettings: DEFAULT_SETTINGS,
    brainUrl: "https://attic.example",
  }) as const;

const opened = (threadId: ThreadId) =>
  ShellFrameEvents.Navigate({
    path: formatRoute(
      Route.Thread({ brainId: BRAIN_A, threadId, approvalId: Option.none() })
    ),
  });

const providerTab = (name: string) => HtmlLocator.role("tab", { name });

const next = press("}", "BracketRight", { ctrl: true, shift: true });

const previous = press("{", "BracketLeft", { meta: true, shift: true });

const childProps = (node: unknown, key: string): Option.Option<unknown> => {
  if (Predicate.isIterable(node) && !Predicate.isString(node)) {
    return Option.firstSomeOf([...node].map((each) => childProps(each, key)));
  }

  if (!Predicate.hasProperty(node, "_tag")) {
    return Option.none();
  }

  if (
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

const refTargetsOf = (
  node: unknown,
  refKey: string
): ReadonlyArray<{ readonly key: unknown; readonly pressed: unknown }> => {
  if (Predicate.isIterable(node) && !Predicate.isString(node)) {
    return [...node].flatMap((each) => refTargetsOf(each, refKey));
  }

  const own =
    Predicate.hasProperty(node, "refKey") &&
    node.refKey === refKey &&
    Predicate.hasProperty(node, "elementKey") &&
    Predicate.hasProperty(node, "attrs") &&
    Predicate.hasProperty(node.attrs, "aria-pressed")
      ? [{ key: node.elementKey, pressed: node.attrs["aria-pressed"] }]
      : [];

  return Predicate.hasProperty(node, "children") &&
    Predicate.isIterable(node.children)
    ? [...own, ...refTargetsOf(node.children, refKey)]
    : own;
};

describe("the thread keys", () => {
  it("match the physical key, or the character when a key has no code", () => {
    assert.deepStrictEqual(
      [
        pressedKey("shell", next),
        pressedKey("shell", press("]", "", { ctrl: true, shift: true })),
        pressedKey("shell", press("3", "Digit3", { meta: true })),
        pressedKey("shell", press("3", "Digit3", { meta: true, ctrl: true })),
        pressedKey("shell", { ...next, modal: true }),
        pressedKey("shell", { ...next, composing: true }),
        pressedKey("composer", press("M", "KeyM", { ctrl: true, shift: true })),
        pressedKey("app", press("j", "KeyJ", { meta: true })),
        pressedKey("app", press("j", "KeyJ", { ctrl: true, modal: true })),
        pressedKey("composer", next),
      ],
      [
        Option.some({ id: "next-thread", index: 0 }),
        Option.some({ id: "next-thread", index: 0 }),
        Option.some({ id: "numbered-thread", index: 2 }),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.some({ id: "model-picker", index: 0 }),
        Option.some({ id: "scratch", index: 0 }),
        Option.some({ id: "scratch", index: 0 }),
        Option.none(),
      ]
    );
  });

  it("hides the scratch thread from its own sheet and opens it over no other dialog", () => {
    assert.deepStrictEqual(
      [
        overlayAfterScratchKey("none", false),
        overlayAfterScratchKey("scratch", true),
        overlayAfterScratchKey("none", true),
        overlayAfterScratchKey("add-project", true),
      ],
      ["scratch", "none", "none", "add-project"]
    );
  });

  it("steps through a walk and wraps at both ends", () => {
    const walk = [THREAD, NORTH, SOUTH];

    assert.deepStrictEqual(
      [
        steppedThreadOf(walk, Option.some(THREAD), 1),
        steppedThreadOf(walk, Option.some(SOUTH), 1),
        steppedThreadOf(walk, Option.some(THREAD), -1),
        steppedThreadOf(walk, Option.none(), -1),
        steppedThreadOf([], Option.some(THREAD), 1),
      ],
      [
        Option.some(NORTH),
        Option.some(THREAD),
        Option.some(SOUTH),
        Option.some(SOUTH),
        Option.none(),
      ]
    );
  });

  it("names the keys for the platform", () => {
    assert.deepStrictEqual(
      [
        keyTextOf("next-thread", true),
        keyTextOf("numbered-thread", false),
        keyTextOf("model-picker", false),
        keyTextOf("scratch", true),
      ],
      ["Cmd+Shift+]", "Ctrl+1 to 9", "Ctrl+Shift+M", "Cmd+J"].map(Option.some)
    );
  });
});

describe("moving between threads", () => {
  it.effect(
    "steps through the rows the list draws, wraps at the end and jumps to a numbered row",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps(THREAD));
        s.loaded("sidebar", viewOf(SIDEBAR));

        s.fireDocument("keydown", next)
          .expectDefaultPrevented()
          .emitted(opened(NORTH))
          .props(shellProps(WEST))
          .fireDocument("keydown", next)
          .emitted(opened(THREAD))
          .fireDocument("keydown", previous)
          .emitted(opened(SOUTH))
          .fireDocument("keydown", press("2", "Digit2", { ctrl: true }))
          .emitted(opened(NORTH))
          .fireDocument("keydown", press("4", "Digit4", { ctrl: true }))
          .emitted(opened(WEST))
          .fireDocument("keydown", press("5", "Digit5", { ctrl: true }))
          .expectNone()
          .props(shellProps(EAST))
          .fireDocument("keydown", next)
          .emitted(opened(THREAD));
      })
  );

  it.effect("ignores the keys while a modal is open", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps(THREAD));
      s.loaded("sidebar", viewOf(SIDEBAR));

      s.fireDocument("keydown", { ...next, modal: true }).expectIgnored();
    })
  );
});

describe("opening the composer's pickers from the keyboard", () => {
  it.effect(
    "asks the model picker to open on its models, then its thinking",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ComposerNoDeps, {
          brainId: BRAIN_A,
          target: ComposerTarget.Thread({
            threadId: THREAD,
            model: Option.some(SONNET),
            permissions: { mode: "full-access", allow: [] },
            modes: PICKABLE_MODES,
            working: false,
            stopRequested: false,
          }),
          sendShortcut: "enter",
          followUp: "queue",
          workspaceLabel: "Project checkout",
          placeholder: "Write to this thread",
          history: [],
        });
        s.loaded("settings", viewOf(brainSettings()));
        const picker = `model:${THREAD}`;

        assert.deepStrictEqual(
          openRequestOf(s.view, picker),
          Option.some(NO_OPEN_REQUEST)
        );

        s.fireDocument("keydown", {
          ...press("M", "KeyM", { meta: true, shift: true }),
          editable: true,
        }).expectDefaultPrevented();

        assert.deepStrictEqual(
          openRequestOf(s.view, picker),
          Option.some({ count: 1, part: "models" })
        );

        s.fireDocument(
          "keydown",
          press("E", "KeyE", { ctrl: true, shift: true })
        );

        assert.deepStrictEqual(
          openRequestOf(s.view, picker),
          Option.some({ count: 2, part: "thinking" })
        );
      })
  );

  it.effect(
    "opens the model listbox when asked and switches provider with Mod+Shift+arrows",
    () =>
      Effect.gen(function* () {
        const props = {
          selected: Option.some(SONNET),
          fallbackLabel: "Choose a model",
          triggerLabel: "Choose model",
          placement: "up",
          showThinking: true,
          excludeBridge: false,
          allowClear: false,
          openRequest: NO_OPEN_REQUEST,
        } as const;
        const s = yield* HtmlScene.make(ModelPickerNoDeps, props);
        const dialog = HtmlLocator.role("dialog", { name: "Choose model" });
        s.loaded("settings", viewOf(brainSettings()));

        assert.notInclude(s.subscriptions.join(" "), "open-request");

        s.expect(dialog)
          .toBeAbsent()
          .props({ ...props, openRequest: { count: 1, part: "models" } });

        assert.include(s.subscriptions, "open-request:1");

        s.subscription(
          "open-request:1",
          ModelPickerMessage.RequestedOpen({ part: "models" })
        )
          .expectExact(HtmlCommand.Focus)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(dialog)
          .toExist()
          .expect(HtmlLocator.role("textbox", { name: "Search models" }))
          .toExist()
          .expect(providerTab("Claude Bridge"))
          .toHaveAttribute("aria-selected", "true")
          .fire(dialog, "keydown", {
            key: "ArrowDown",
            shift: true,
            ctrl: false,
            meta: true,
            composing: false,
          })
          .expectDefaultPrevented()
          .expect(providerTab("OpenCode Go"))
          .toHaveAttribute("aria-selected", "true");
      })
  );

  it.effect(
    "focuses the chosen thinking level, or the first when it has no button",
    () =>
      Effect.gen(function* () {
        const targets = yield* Effect.forEach(
          [`${OPUS}:high`, `${OPUS}:xhigh`],
          (spec) =>
            Effect.gen(function* () {
              const s = yield* HtmlScene.make(ModelPickerNoDeps, {
                selected: Option.some(spec),
                fallbackLabel: "Choose a model",
                triggerLabel: "Choose model",
                placement: "up",
                showThinking: true,
                excludeBridge: false,
                allowClear: false,
                openRequest: { count: 3, part: "thinking" },
              });
              s.loaded("settings", viewOf(brainSettings()));

              s.subscription(
                "open-request:3",
                ModelPickerMessage.RequestedOpen({ part: "thinking" })
              ).expectExact(HtmlCommand.Focus);

              assert.nestedPropertyVal(
                s.pending[0]?.command.args,
                "ref.key",
                "ModelPicker.thinking"
              );
              s.resolve(HtmlCommand.Focus, { found: true });

              return refTargetsOf(s.view, "ModelPicker.thinking");
            })
        );

        assert.deepStrictEqual(targets, [
          [{ key: "high", pressed: "true" }],
          [{ key: "off", pressed: "false" }],
        ]);
      })
  );
});

describe("the Keyboard section", () => {
  it.effect("lists every key the table drives", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        brainId: BRAIN_A,
        brainUrl: "https://attic.example",
        brainName: "Attic",
        clientSettings: DEFAULT_SETTINGS,
      });
      s.keepPending("settings").keepPending("executor");
      const section = HtmlLocator.role("region", { name: "Keyboard" });

      s.expect(section)
        .toHaveText(/Previous thread in the list.*Ctrl\+Shift\+\[/u)
        .expect(section)
        .toHaveText(/Open the thread in that row of the list.*Ctrl\+1 to 9/u)
        .expect(section)
        .toHaveText(/Choose the permission mode.*Ctrl\+Shift\+A/u)
        .expect(section)
        .toHaveText(/Search threads and actions.*Ctrl\+K/u)
        .expect(section)
        .toHaveText(/Go to a file in the thread's folder.*Ctrl\+P/u)
        .expect(section)
        .toHaveText(
          /Search the contents of the thread's folder.*Ctrl\+Shift\+F/u
        )
        .expect(section)
        .toHaveText(/Reopen the side panel's last closed tab.*Ctrl\+Shift\+T/u)
        .expect(section)
        .toHaveText(/Show or hide the thread's terminal.*Ctrl\+`/u)
        .expect(section)
        .toHaveText(
          /Send the oldest queued message now, or resume a held queue.*Ctrl\+Shift\+Enter/u
        )
        .expect(section)
        .toHaveText(/Move focus to the previous area.*Shift\+F6/u)
        .expect(
          Locator.inside(
            Locator.attr("data-slot", "key-list"),
            Locator.tag("dt")
          )
        )
        .toHaveCount(21);
    })
  );
});
