import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { EarlierThread } from "@cairn/domain/views/EarlierThreadsQuery";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { App, AppMessage, overlayAfterPaletteKey } from "../src/App.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import type { BrainLine } from "../src/features/brains/BrainSwitcher.ts";
import {
  CommandPaletteEvents,
  CommandPaletteNoDeps,
  findKeyInit,
  PALETTE_DIALOG_KEY,
  PressFindKey,
} from "../src/features/palette/CommandPalette.ts";
import { paletteSectionsOf } from "../src/features/palette/PaletteItems.ts";
import type { PaletteSource } from "../src/features/palette/PaletteItems.ts";
import {
  ShellFrame,
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import { isFindShortcut } from "../src/features/thread/ThreadView.ts";
import { ConnectBrains } from "../src/queries/BrainCommands.ts";
import {
  CopyFailed,
  CopyText,
  LoadClient,
  NavigateTo,
  SaveClientSettings,
} from "../src/queries/ClientCommands.ts";
import { AT, BRAIN_A, BRAIN_B, THREAD, viewOf } from "./Fixtures.ts";

const GARDEN = ProjectId.make("project-garden");

const WORKSHOP = ProjectId.make("project-workshop");

const EAST = ThreadId.make("thread-east");

const BENCH = ThreadId.make("thread-bench");

const NORTH = ThreadId.make("thread-north");

const OLD_PLAN = ThreadId.make("thread-old-plan");

const PAGE = "https://attic.example";

const run = (activity: "idle" | "working") =>
  ({
    activity,
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  }) as const;

const threadRow = (
  threadId: ThreadId,
  title: string,
  managed: boolean,
  activity: "idle" | "working" = "idle"
): ThreadRow => ({
  threadId,
  title: Option.some(title),
  model: Option.none(),
  relation: managed ? Option.some("subagent") : Option.none(),
  run: run(activity),
  resting: activity === "idle",
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
});

const projectRow = (
  projectId: ProjectId,
  title: string,
  projectThread: ThreadRow,
  managed: ReadonlyArray<ThreadRow>
): ProjectRow => ({
  projectId,
  title,
  isScratch: false,
  projectThread: Option.some(projectThread),
  managed,
  topLevel: [],
  liveCount: managed.filter((row) => !row.resting).length,
  restingCount: managed.filter((row) => row.resting).length,
  earlierCount: 1,
  pendingRequests: 0,
  needsYou: false,
});

const SIDEBAR: ShellSidebar = {
  projects: [],
  threads: [],
  requests: [],
  goals: [],
  visits: [],
  rows: [
    projectRow(GARDEN, "Garden", threadRow(THREAD, "Garden", false), [
      threadRow(EAST, "East bed", true),
    ]),
    projectRow(WORKSHOP, "Workshop", threadRow(BENCH, "Workshop", false), [
      threadRow(NORTH, "North bed lumber", true, "working"),
    ]),
  ],
  needsYouCount: 0,
};

const OLD_GARDEN_PLAN: EarlierThread = {
  threadId: OLD_PLAN,
  projectId: GARDEN,
  title: Option.some("Old planting plan"),
  requestedAt: AT,
  replacedAt: DateTime.add(AT, { days: 1 }),
};

const line = (
  brainId: typeof BRAIN_A,
  name: string,
  generation = 1
): BrainLine => ({
  brainId,
  name,
  url: `https://${name.toLowerCase()}.example`,
  state: "live",
  problem: Option.none(),
  generation,
});

const BRAINS = [line(BRAIN_A, "Attic"), line(BRAIN_B, "Cellar")];

const paletteProps = {
  brainId: BRAIN_A,
  brains: BRAINS,
  open: true,
  activeProject: Option.some(GARDEN),
  openThread: Option.some(THREAD),
  theme: "dark",
  pageOrigin: PAGE,
} as const;

const search = HtmlLocator.role("combobox", {
  name: "Search threads and actions",
});

const option = (name: string | RegExp) => HtmlLocator.role("option", { name });

const highlighted = Locator.attr("data-highlighted", "true");

const key = (name: string, fields: { readonly ctrl?: boolean } = {}) =>
  ({
    key: name,
    shift: false,
    ctrl: fields.ctrl ?? false,
    meta: false,
    alt: false,
    composing: false,
  }) as const;

const threadPath = (threadId: ThreadId) =>
  formatRoute(
    Route.Thread({ brainId: BRAIN_A, threadId, approvalId: Option.none() })
  );

const openPalette = Effect.gen(function* () {
  const s = yield* HtmlScene.make(CommandPaletteNoDeps, paletteProps);

  return s
    .loaded("sidebar", viewOf(SIDEBAR))
    .loaded("earlier", [{ entries: [OLD_GARDEN_PLAN], cursor: null }]);
});

interface PlacedChild {
  readonly key: string;
  readonly props: unknown;
}

const placedChildren = (node: Locator.Node): ReadonlyArray<PlacedChild> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [{ key: node.key, props: node.props }]
    : []),
  ...(node.children ?? []).flatMap(placedChildren),
];

const propsAt = (node: Locator.Node, childKey: string): unknown =>
  placedChildren(node).find((child) => child.key === childKey)?.props;

const overlayAt = (node: Locator.Node, childKey: string): unknown => {
  const props = propsAt(node, childKey);

  return Predicate.hasProperty(props, "overlay") ? props.overlay : undefined;
};

const findPayloadOf = (apple: boolean) => {
  const init = findKeyInit(apple);

  return {
    key: init.key,
    ctrl: init.ctrlKey,
    meta: init.metaKey,
    alt: init.altKey,
  };
};

describe("opening the command palette", () => {
  it("toggles on its key and opens over no other dialog", () => {
    assert.deepStrictEqual(
      [
        overlayAfterPaletteKey("none", false),
        overlayAfterPaletteKey("palette", true),
        overlayAfterPaletteKey("scratch", true),
        overlayAfterPaletteKey("add-project", true),
      ],
      ["palette", "none", "scratch", "add-project"]
    );
  });

  it.effect("opens on Mod+K anywhere in the app and closes on it again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(LoadClient, {
        path: threadPath(THREAD),
        activeBrainId: Option.some(BRAIN_A),
        pairedBrains: 1,
        pageAddress: Option.none(),
        settings: DEFAULT_SETTINGS,
      })
        .resolve(ConnectBrains, Component.noop)
        .subscription(
          "connections",
          AppMessage.ChangedConnections({
            brains: [
              {
                brainId: BRAIN_A,
                name: "Attic",
                url: PAGE,
                state: "live",
                problem: Option.none(),
                mount: 1,
              },
            ],
          })
        );

      const shell = `${BRAIN_A}:1`;

      assert.strictEqual(overlayAt(s.root, shell), "none");

      s.fireDocument("keydown", {
        ...key("k", { ctrl: true }),
        code: "KeyK",
        editable: true,
      }).expectDefaultPrevented();

      assert.strictEqual(overlayAt(s.root, shell), "palette");

      s.fireDocument("keydown", {
        ...key("k", { ctrl: true }),
        code: "KeyK",
        modal: true,
      }).expectDefaultPrevented();

      assert.strictEqual(overlayAt(s.root, shell), "none");

      s.childEmit(
        ShellFrame,
        shell,
        ShellFrameEvents.ChangedOverlay({ overlay: "palette" })
      )
        .childEmit(
          ShellFrame,
          shell,
          ShellFrameEvents.Navigate({ path: threadPath(NORTH) })
        )
        .expectExact(NavigateTo)
        .resolve(NavigateTo, Component.noop);

      assert.strictEqual(overlayAt(s.root, shell), "none");
    })
  );

  it.effect("opens from the search button at the head of the thread list", () =>
    Effect.gen(function* () {
      const props = {
        brainId: BRAIN_A,
        brains: BRAINS,
        route: Route.Thread({
          brainId: BRAIN_A,
          threadId: EAST,
          approvalId: Option.none(),
        }),
        panel: "none",
        overlay: "none",
        clientSettings: DEFAULT_SETTINGS,
        brainUrl: PAGE,
      } as const;
      const s = yield* HtmlScene.make(ShellFrameNoDeps, props);
      s.loaded("sidebar", viewOf(SIDEBAR));
      const palette = `palette:${BRAIN_A}`;

      assert.nestedPropertyVal(propsAt(s.root, palette), "open", false);

      s.click(
        HtmlLocator.role("button", { name: "Search threads and actions" })
      )
        .emitted(ShellFrameEvents.ChangedOverlay({ overlay: "palette" }))
        .props({ ...props, overlay: "palette" });

      assert.deepInclude(propsAt(s.root, palette), {
        open: true,
        activeProject: Option.some(GARDEN),
        openThread: Option.some(EAST),
        theme: "dark",
      });

      s.childEmit(
        CommandPaletteNoDeps,
        palette,
        CommandPaletteEvents.Navigate({ path: threadPath(NORTH) })
      ).emitted(ShellFrameEvents.Navigate({ path: threadPath(NORTH) }));
    })
  );

  it.effect("closes the phone drawer when its search button opens it", () =>
    Effect.gen(function* () {
      const props = {
        brainId: BRAIN_A,
        brains: BRAINS,
        route: Route.Thread({
          brainId: BRAIN_A,
          threadId: EAST,
          approvalId: Option.none(),
        }),
        panel: "none",
        overlay: "none",
        clientSettings: DEFAULT_SETTINGS,
        brainUrl: PAGE,
      } as const;
      const s = yield* HtmlScene.make(ShellFrameNoDeps, props);
      const drawer = Locator.attr("data-slot", "drawer");

      s.loaded("sidebar", viewOf(SIDEBAR))
        .click(HtmlLocator.role("button", { name: "Open menu" }))
        .expect(drawer)
        .toHaveAttributes({ "data-open": "true" })
        .click(
          HtmlLocator.role("button", { name: "Search threads and actions" })
        )
        .emitted(ShellFrameEvents.ChangedOverlay({ overlay: "palette" }))
        .expect(drawer)
        .toHaveAttributes({ "data-open": "false" });
    })
  );
});

describe("finding with the command palette", () => {
  it.effect(
    "lists a managed thread of another project by part of its title and opens it on Enter",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "lumber")
          .keepPending("messages")
          .expect(option(/North bed lumber/u))
          .toHaveText(/Workshop · Subagent · Working/u)
          .expect(highlighted)
          .toHaveText(/North bed lumber/u)
          .expect(option(/East bed/u))
          .toBeAbsent()
          .fire(search, "keydown", key("Enter"))
          .expectDefaultPrevented()
          .emitted(CommandPaletteEvents.Navigate({ path: threadPath(NORTH) }));
      })
  );

  it.effect(
    "lists the open project's earlier threads and moves the highlight with the arrow keys",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "plan")
          .keepPending("messages")
          .expect(option(/Old planting plan/u))
          .toHaveText(/Garden · Earlier project thread/u)
          .type(search, "bed")
          .keepPending("messages")
          .expect(highlighted)
          .toHaveText(/East bed/u)
          .fire(search, "keydown", key("ArrowDown"))
          .expectExact(HtmlCommand.ScrollIntoView)
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(highlighted)
          .toHaveText(/North bed lumber/u)
          .fire(search, "keydown", key("ArrowDown"))
          .expectExact(HtmlCommand.ScrollIntoView)
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(highlighted)
          .toHaveText(/East bed/u)
          .click(option(/North bed lumber/u))
          .emitted(CommandPaletteEvents.Navigate({ path: threadPath(NORTH) }));
      })
  );

  it.effect("runs the row it shows highlighted after the list shrinks", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;
      const shrunk: ShellSidebar = {
        ...SIDEBAR,
        rows: [
          projectRow(GARDEN, "Garden", threadRow(THREAD, "Garden", false), []),
        ],
      };

      s.fire(search, "keydown", key("ArrowUp"))
        .expectExact(HtmlCommand.ScrollIntoView)
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(highlighted)
        .toHaveText("Switch to Cellar")
        .loaded("sidebar", viewOf(shrunk))
        .expect(highlighted)
        .toHaveText("Find in this thread")
        .fire(search, "keydown", key("Enter"))
        .expectDefaultPrevented()
        .emitted(CommandPaletteEvents.Closed());
    })
  );

  it.effect("says so when nothing matches", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;

      s.type(search, "zzqqxx")
        .keepPending("messages")
        .expect(Locator.attr("data-slot", "command-palette-empty"))
        .toHaveText("No thread or action matches that.")
        .fire(search, "keydown", key("Enter"))
        .expectDefaultPrevented();
    })
  );

  it("puts the actions first when an action matches better than any thread", () => {
    const source: PaletteSource = {
      brainId: BRAIN_A,
      brains: BRAINS,
      sidebar: Option.some(SIDEBAR),
      earlier: [],
      activeProject: Option.some(GARDEN),
      openThread: Option.none(),
      theme: "light",
      apple: true,
    };
    const labels = (query: string) =>
      paletteSectionsOf(source, query).map((section) => [
        section.label,
        section.items.map((item) => item.label),
      ]);

    assert.deepStrictEqual(labels("settings"), [
      ["Actions", ["Open settings"]],
    ]);
    assert.deepStrictEqual(labels("cellar"), [
      ["Actions", ["Switch to Cellar"]],
    ]);
    assert.deepStrictEqual(labels("lumbr"), [
      ["Threads", ["North bed lumber"]],
    ]);
    assert.deepStrictEqual(labels("")[0], [
      "Threads",
      ["Garden", "East bed", "Workshop", "North bed lumber"],
    ]);
    assert.deepStrictEqual(labels("")[1]?.[1], [
      "Show the scratch thread",
      "Add a project",
      "Switch to the dark theme",
      "Open settings",
      "Open usage",
      "Switch to Cellar",
    ]);
  });
});

describe("the command palette's actions", () => {
  it.effect("saves the other theme in the client settings", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;
      const light = { ...DEFAULT_SETTINGS, theme: "light" } as const;

      s.type(search, "theme")
        .keepPending("messages")
        .expect(highlighted)
        .toHaveText("Switch to the light theme")
        .fire(search, "keydown", key("Enter"))
        .expectDefaultPrevented()
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { theme: "light" },
      });

      s.resolve(SaveClientSettings, light).emitted(
        CommandPaletteEvents.ChangedClientSettings({ settings: light }),
        CommandPaletteEvents.Closed()
      );
    })
  );

  it.effect("closes on Escape as a modal dialog and starts empty again", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;

      s.expect(
        Locator.and(
          HtmlLocator.role("dialog", { name: "Search threads and actions" }),
          Locator.attr("aria-modal", "true")
        )
      ).toExist();

      s.type(search, "east")
        .keepPending("messages")
        .childEmit(
          Dialog,
          PALETTE_DIALOG_KEY,
          DialogEvents.RequestedClose({ reason: "escape-key" })
        )
        .emitted(CommandPaletteEvents.Closed())
        .expect(search)
        .toHaveValue("");
    })
  );

  it.effect(
    "finds in the open thread by pressing the find key once the palette has closed",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "find")
          .keepPending("messages")
          .expect(highlighted)
          .toHaveText("Find in this thread")
          .fire(search, "keydown", key("Enter"))
          .expectDefaultPrevented()
          .emitted(CommandPaletteEvents.Closed())
          .expectNone()
          .props({ ...paletteProps, open: false })
          .childEmit(
            Dialog,
            PALETTE_DIALOG_KEY,
            DialogEvents.Settled({ open: false })
          )
          .expectExact(PressFindKey)
          .resolve(PressFindKey, Component.noop);
      })
  );

  it("presses the key the thread view opens its find bar on", () => {
    assert.deepStrictEqual(
      [
        isFindShortcut(findPayloadOf(true), true),
        isFindShortcut(findPayloadOf(false), false),
      ],
      [true, true]
    );
  });

  it.effect(
    "copies the open thread's address and says so when the browser refuses",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "copy link")
          .keepPending("messages")
          .fire(search, "keydown", key("Enter"))
          .expectDefaultPrevented()
          .expectExact(CopyText);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          text: `${PAGE}${threadPath(THREAD)}`,
        });

        s.fail(CopyText, new CopyFailed({ reason: "refused" }))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/did not let Cairn copy the link/u)
          .click(option("Copy link to this thread"))
          .expectExact(CopyText)
          .resolve(CopyText, true)
          .emitted(CommandPaletteEvents.Closed());
      })
  );

  it.effect("offers no thread actions where no thread is open", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CommandPaletteNoDeps, {
        ...paletteProps,
        openThread: Option.none(),
      });
      s.loaded("sidebar", viewOf(SIDEBAR)).loaded("earlier", [
        { entries: [], cursor: null },
      ]);

      s.expect(option("Find in this thread"))
        .toBeAbsent()
        .expect(option("Copy link to this thread"))
        .toBeAbsent()
        .click(option("Switch to Cellar"))
        .emitted(
          CommandPaletteEvents.Closed(),
          CommandPaletteEvents.SelectedBrain({ brainId: BRAIN_B })
        );
    })
  );
});
