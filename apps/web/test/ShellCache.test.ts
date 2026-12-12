import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
import type { RunActivity } from "@cairn/domain/Types";
import {
  ShellSidebar,
  shellSidebarOf,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { App, AppMessage } from "../src/App.ts";
import { BrainCatalog, brainUrlOf } from "../src/domain/BrainCatalog.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  SHELL_CACHE_MAX_AGE,
  ShellCache,
  shellKeyOf,
} from "../src/domain/ShellCache.ts";
import type { CachedShell } from "../src/domain/ShellCache.ts";
import {
  BrainSwitcherEvents,
  BrainSwitcherNoDeps,
} from "../src/features/brains/BrainSwitcher.ts";
import {
  CachedShells,
  CachedShellsMessage,
  ForgetShells,
  KEEP_INTERVAL,
  KeepShell,
  LoadCachedShells,
  makeKeepShell,
  ShellCacheKeeperNoDeps,
  ShellCacheLoader,
  ShellCacheLoaderEvents,
  ShellCacheLoaderMessage,
  ShellCacheLoaderNoDeps,
  ShellCacheOwner,
} from "../src/features/shell/CachedShells.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import { DelayedStatus } from "../src/kit/DelayedStatus.ts";
import { ConnectBrains, ForgetBrain } from "../src/queries/BrainCommands.ts";
import { LoadClient, NavigateTo } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, BRAIN_B, viewOf } from "./Fixtures.ts";

const AT = "2026-12-01T10:00:00Z";

const GARDEN = ProjectId.make("project-garden");

const SHED = ProjectId.make("project-shed");

const GARDEN_THREAD = ThreadId.make("thread-garden");

const SEEDLINGS = ThreadId.make("thread-seedlings");

const runOf = (activity: RunActivity) => ({
  activity,
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

const projectOf = (projectId: ProjectId, title: string) => ({
  projectId,
  title,
  root: `/home/${title.toLowerCase()}`,
  isScratch: false,
  projectThreadId: Option.none<ThreadId>(),
  earlierThreadIds: [],
});

const sidebarWith = (
  projects: ReadonlyArray<ReturnType<typeof projectOf>>,
  seedlings: Option.Option<string>
): ShellSidebar =>
  shellSidebarOf({
    projects: projects.map((project) =>
      project.projectId === GARDEN
        ? { ...project, projectThreadId: Option.some(GARDEN_THREAD) }
        : project
    ),
    threads: [
      {
        threadId: GARDEN_THREAD,
        projectId: GARDEN,
        lineage: Option.none(),
        title: Option.some("Garden"),
        model: Option.none(),
        run: runOf("idle"),
        requestedAt: Schema.decodeSync(Schema.DateTimeUtcFromString)(AT),
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      },
      ...Option.toArray(seedlings).map((title) => ({
        threadId: SEEDLINGS,
        projectId: GARDEN,
        lineage: Option.some({
          parentThreadId: GARDEN_THREAD,
          rootThreadId: GARDEN_THREAD,
          relation: "subagent" as const,
          depth: 1,
        }),
        title: Option.some(title),
        model: Option.none(),
        run: runOf("working"),
        requestedAt: Schema.decodeSync(Schema.DateTimeUtcFromString)(AT),
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      })),
    ],
    requests: [],
    goals: [],
    visits: [],
  });

const CACHED_SIDEBAR = sidebarWith(
  [projectOf(GARDEN, "Garden")],
  Option.some("Seedlings")
);

const LIVE_SIDEBAR = sidebarWith(
  [projectOf(GARDEN, "Garden"), projectOf(SHED, "Shed")],
  Option.some("Seedlings")
);

const cachedOf = (
  brainId: BrainId,
  sidebar: ShellSidebar,
  savedAt = 0
): CachedShell => ({ brainId, sidebar, savedAt });

const sameSidebar = Schema.toEquivalence(ShellSidebar);

const slot = (name: string) => Locator.attr("data-slot", name);

const projectBubble = (name: string) =>
  Locator.and(slot("project-bubble"), Locator.attr("aria-label", name));

const threadRow = (threadId: ThreadId) =>
  Locator.and(slot("thread-row"), Locator.attr("data-thread", threadId));

const placedChildren = (
  node: Locator.Node
): ReadonlyArray<{ readonly key: string; readonly props: unknown }> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [{ key: node.key, props: node.props }]
    : []),
  ...(node.children ?? []).flatMap(placedChildren),
];

const placedChildKeys = (node: Locator.Node): ReadonlyArray<string> =>
  placedChildren(node).map((child) => child.key);

const forgetOf = (node: Locator.Node): unknown => {
  const props = placedChildren(node).find(
    (child) => child.key === "shell-cache-loader"
  )?.props;

  return Predicate.hasProperty(props, "forget") ? props.forget : undefined;
};

const pairHere = (brainIds: ReadonlyArray<BrainId>) =>
  Effect.gen(function* () {
    const catalog = yield* BrainCatalog;

    yield* Effect.forEach(
      brainIds,
      (brainId) =>
        catalog.addOrUpdate({
          brainId,
          name: brainId,
          url: Option.getOrThrow(brainUrlOf(`https://${brainId}.example`)),
          deviceId: Option.none(),
          authMode: "device",
          sameOrigin: false,
        }),
      { discard: true }
    );
  });

const cacheOver = <E>(store: Layer.Layer<KeyValueStore.KeyValueStore, E>) =>
  ShellCache.layerNoDeps.pipe(
    Layer.provideMerge(
      Layer.merge(
        store,
        BrainCatalog.layerNoDeps.pipe(
          Layer.provide(Layer.fresh(KeyValueStore.layerMemory))
        )
      )
    )
  );

const storeAndCache = cacheOver(KeyValueStore.layerMemory);

const storeThatCannotRead = Layer.effect(
  KeyValueStore.KeyValueStore,
  Effect.gen(function* () {
    const memory = yield* KeyValueStore.KeyValueStore;

    return KeyValueStore.KeyValueStore.of({
      ...memory,
      get: (key) =>
        Effect.fail(
          new KeyValueStore.KeyValueStoreError({
            message: "the database is busy",
            method: "get",
            key,
          })
        ),
    });
  })
).pipe(Layer.provideMerge(KeyValueStore.layerMemory));

describe("the shell cache on this device", () => {
  it.effect("lists a brain's shell on the next start as it was kept", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;

      yield* pairHere([BRAIN_A]);

      yield* TestClock.adjust(Duration.minutes(5));
      yield* cache.keep(BRAIN_A, CACHED_SIDEBAR);

      const shells = yield* cache.shells;

      assert.deepStrictEqual(
        shells.map((shell) => [shell.brainId, shell.savedAt]),
        [[BRAIN_A, Duration.toMillis(Duration.minutes(5))]]
      );
      assert.isTrue(
        shells.every((shell) => sameSidebar(shell.sidebar, CACHED_SIDEBAR))
      );
    }).pipe(Effect.provide(storeAndCache))
  );

  it.effect("ignores and drops a shell kept more than twelve hours ago", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN_A, BRAIN_B]);
      yield* cache.keep(BRAIN_A, CACHED_SIDEBAR);
      yield* TestClock.adjust(Duration.hours(11));
      yield* cache.keep(BRAIN_B, CACHED_SIDEBAR);
      yield* TestClock.adjust(Duration.hours(2));

      const shells = yield* cache.shells;

      assert.deepStrictEqual(
        Duration.toMillis(SHELL_CACHE_MAX_AGE),
        Duration.toMillis(Duration.hours(12))
      );
      assert.deepStrictEqual(
        shells.map((shell) => shell.brainId),
        [BRAIN_B]
      );
      assert.deepStrictEqual(yield* store.keys, [shellKeyOf(BRAIN_B)]);
    }).pipe(Effect.provide(storeAndCache))
  );

  it.effect("forgets a refused brain's shell and keeps the others", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;

      yield* pairHere([BRAIN_A, BRAIN_B]);
      yield* cache.keep(BRAIN_A, CACHED_SIDEBAR);
      yield* cache.keep(BRAIN_B, CACHED_SIDEBAR);
      yield* cache.forget([BRAIN_A]);

      assert.deepStrictEqual(
        (yield* cache.shells).map((shell) => shell.brainId),
        [BRAIN_B]
      );
    }).pipe(Effect.provide(storeAndCache))
  );

  it.effect("drops a stored shell this build cannot read", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN_A]);
      yield* store.set(shellKeyOf(BRAIN_A), '{"brainId":"brain-attic"}');

      assert.deepStrictEqual(yield* cache.shells, []);
      assert.deepStrictEqual(yield* store.keys, []);
    }).pipe(Effect.provide(storeAndCache))
  );

  it.effect("drops the shell of a brain no longer paired here", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN_B]);
      yield* cache.keep(BRAIN_A, CACHED_SIDEBAR);
      yield* cache.keep(BRAIN_B, CACHED_SIDEBAR);

      assert.deepStrictEqual(
        (yield* cache.shells).map((shell) => shell.brainId),
        [BRAIN_B]
      );
      assert.deepStrictEqual(yield* store.keys, [shellKeyOf(BRAIN_B)]);
    }).pipe(Effect.provide(storeAndCache))
  );

  it.effect("keeps a stored shell it could not read this time", () =>
    Effect.gen(function* () {
      const cache = yield* ShellCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN_A]);
      yield* cache.keep(BRAIN_A, CACHED_SIDEBAR);

      assert.deepStrictEqual(yield* cache.shells, []);
      assert.deepStrictEqual(yield* store.keys, [shellKeyOf(BRAIN_A)]);
    }).pipe(Effect.provide(cacheOver(storeThatCannotRead)))
  );

  it.effect("writes a sidebar at once and holds the next for a second", () =>
    Effect.gen(function* () {
      const keep = yield* makeKeepShell;
      const cache = yield* ShellCache;

      yield* pairHere([BRAIN_A]);
      const running = yield* Effect.forkChild(
        keep({ brainId: BRAIN_A, sidebar: CACHED_SIDEBAR })
      );

      yield* Effect.yieldNow;

      assert.deepStrictEqual(
        (yield* cache.shells).map((shell) => shell.brainId),
        [BRAIN_A]
      );
      assert.isUndefined(running.pollUnsafe());

      yield* TestClock.adjust(KEEP_INTERVAL);

      const kept = yield* Fiber.join(running);

      assert.strictEqual(kept.brainId, BRAIN_A);
    }).pipe(Effect.provide(storeAndCache))
  );
});

const shellProps = (
  route: Route,
  state: "live" | "reconnecting" | "unauthenticated" = "live"
) => ({
  brainId: BRAIN_A,
  brains: [
    {
      brainId: BRAIN_A,
      name: "Attic",
      url: "https://attic.example",
      state,
      problem: Option.none(),
      generation: 1,
    },
  ],
  route,
  panel: "none" as const,
  overlay: "none" as const,
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
});

const HOME = Route.BrainHome({ brainId: BRAIN_A });

describe("a reload with a cached shell", () => {
  it.effect(
    "draws the cached rows before the view answers, then the live ones",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps(HOME));

        s.givenChild(DelayedStatus, "projects-loading", {
          phase: "held",
          shown: Option.none(),
        })
          .expect(Locator.text("Loading projects"))
          .toExist()
          .shared(CachedShells, [cachedOf(BRAIN_A, CACHED_SIDEBAR)])
          .expect(projectBubble("Garden"))
          .toExist()
          .expect(slot("shell-catching-up"))
          .toHaveText("· Catching up")
          .expect(Locator.text("Loading projects"))
          .toBeAbsent()
          .expect(Locator.text("Attic / Garden"))
          .toExist()
          .loaded("sidebar", viewOf(LIVE_SIDEBAR))
          .expect(slot("shell-catching-up"))
          .toBeAbsent()
          .expect(projectBubble("Shed"))
          .toExist()
          .expect(projectBubble("Garden"))
          .toExist();
      })
  );

  it.effect("draws no other brain's cached rows", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps(HOME));

      s.shared(CachedShells, [cachedOf(BRAIN_B, CACHED_SIDEBAR)])
        .givenChild(DelayedStatus, "projects-loading", {
          phase: "held",
          shown: Option.none(),
        })
        .expect(Locator.text("Loading projects"))
        .toExist()
        .expect(projectBubble("Garden"))
        .toBeAbsent()
        .loaded("sidebar", viewOf(LIVE_SIDEBAR));
    })
  );

  it.effect(
    "keeps the live rows when an older cache arrives or the view fails",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps(HOME));

        s.loaded("sidebar", viewOf(LIVE_SIDEBAR))
          .shared(CachedShells, [cachedOf(BRAIN_A, CACHED_SIDEBAR)])
          .expect(projectBubble("Shed"))
          .toExist()
          .expect(slot("shell-catching-up"))
          .toBeAbsent()
          .loadFailed("sidebar", { _tag: "TimedOut" })
          .expect(Locator.text("The projects could not be read."))
          .toExist()
          .expect(slot("shell-catching-up"))
          .toBeAbsent();
      })
  );

  it.effect("keeps no cache for a brain that refuses this device", () =>
    Effect.gen(function* () {
      const keeper = `shell-cache:${BRAIN_A}`;
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(HOME, "unauthenticated")
      );

      s.loaded("sidebar", viewOf(LIVE_SIDEBAR));

      assert.notInclude(placedChildKeys(s.root), keeper);

      s.props(shellProps(HOME, "live"));

      assert.include(placedChildKeys(s.root), keeper);

      s.props(shellProps(HOME, "reconnecting"));

      assert.include(placedChildKeys(s.root), keeper);
    })
  );

  it.effect("names the page in the phone header", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(Route.Scheduled({ brainId: BRAIN_A }))
      );

      s.loaded("sidebar", viewOf(LIVE_SIDEBAR))
        .expect(Locator.text("Attic / Scheduled"))
        .toExist()
        .props(shellProps(Route.Usage({ brainId: BRAIN_A })))
        .expect(Locator.text("Attic / Usage"))
        .toExist()
        .props(shellProps(Route.Settings({ brainId: BRAIN_A })))
        .expect(Locator.text("Attic / Settings"))
        .toExist()
        .props(shellProps(HOME))
        .expect(Locator.text("Attic / Garden"))
        .toExist();
    })
  );
});

const statusOf = (
  state: "connecting" | "offline" | "unauthenticated",
  problem: Option.Option<"unreachable" | "unauthenticated">
) => ({
  brainId: BRAIN_A,
  name: "Attic",
  url: "https://attic.example",
  state,
  problem,
  mount: 0,
});

describe("the offline screen with a cached shell", () => {
  it.effect(
    "lists the last rows read only while the brain cannot be reached",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(App, {});

        s.resolve(LoadClient, {
          path: formatRoute(HOME),
          activeBrainId: Option.some(BRAIN_A),
          pairedBrains: 1,
          pageAddress: Option.none(),
          settings: DEFAULT_SETTINGS,
        })
          .givenChild(ShellCacheOwner, "shell-cache", {
            shells: [cachedOf(BRAIN_A, CACHED_SIDEBAR)],
          })
          .expect(slot("brain-offline"))
          .toExist()
          .expect(projectBubble("Garden"))
          .toExist()
          .expect(threadRow(SEEDLINGS))
          .toExist()
          .expect(slot("shell-catching-up"))
          .toHaveText("Brain · Catching up")
          .expect(slot("brain-connecting"))
          .toHaveText("Connecting to this brain")
          .resolve(ConnectBrains, Component.noop)
          .subscription(
            "connections",
            AppMessage.ChangedConnections({
              brains: [statusOf("offline", Option.some("unreachable"))],
            })
          )
          .expect(slot("shell-catching-up"))
          .toHaveText("Attic · Read only")
          .expect(Locator.text("Rename project"))
          .toBeAbsent()
          .click(threadRow(SEEDLINGS))
          .expectExact(NavigateTo)
          .resolve(NavigateTo, Component.noop);

        assert.deepStrictEqual(forgetOf(s.root), []);
      })
  );

  it.effect("shows a refused device no cached rows and forgets them", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(LoadClient, {
        path: formatRoute(HOME),
        activeBrainId: Option.some(BRAIN_A),
        pairedBrains: 1,
        pageAddress: Option.none(),
        settings: DEFAULT_SETTINGS,
      })
        .givenChild(ShellCacheOwner, "shell-cache", {
          shells: [cachedOf(BRAIN_A, CACHED_SIDEBAR)],
        })
        .resolve(ConnectBrains, Component.noop)
        .subscription(
          "connections",
          AppMessage.ChangedConnections({
            brains: [
              statusOf("unauthenticated", Option.some("unauthenticated")),
            ],
          })
        )
        .expect(projectBubble("Garden"))
        .toBeAbsent()
        .expect(slot("brain-offline"))
        .toExist();

      assert.deepStrictEqual(forgetOf(s.root), [BRAIN_A]);
    })
  );
});

describe("a cached shell of a brain not paired here", () => {
  it.effect("draws no rows once the brains are known", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(LoadClient, {
        path: formatRoute(HOME),
        activeBrainId: Option.some(BRAIN_A),
        pairedBrains: 1,
        pageAddress: Option.none(),
        settings: DEFAULT_SETTINGS,
      })
        .givenChild(ShellCacheOwner, "shell-cache", {
          shells: [cachedOf(BRAIN_A, CACHED_SIDEBAR)],
        })
        .expect(projectBubble("Garden"))
        .toExist()
        .resolve(ConnectBrains, Component.noop)
        .expect(Locator.text("This brain is not paired here"))
        .toExist()
        .expect(projectBubble("Garden"))
        .toBeAbsent()
        .expect(threadRow(SEEDLINGS))
        .toBeAbsent();
    })
  );

  it.effect("asks the loader to forget a removed brain until it has", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(LoadClient, {
        path: formatRoute(HOME),
        activeBrainId: Option.some(BRAIN_A),
        pairedBrains: 1,
        pageAddress: Option.none(),
        settings: DEFAULT_SETTINGS,
      })
        .resolve(ConnectBrains, Component.noop)
        .subscription(
          "connections",
          AppMessage.ChangedConnections({
            brains: [statusOf("offline", Option.some("unreachable"))],
          })
        );

      assert.deepStrictEqual(forgetOf(s.root), []);

      s.childEmit(
        BrainSwitcherNoDeps,
        BrainSwitcherEvents.Remove({ brainId: BRAIN_A })
      )
        .expectHas(ForgetBrain.make({ brainId: BRAIN_A }))
        .resolve(ForgetBrain, Component.noop)
        .resolve(NavigateTo, Component.noop);

      assert.deepStrictEqual(forgetOf(s.root), [BRAIN_A]);

      s.childEmit(
        ShellCacheLoader,
        "shell-cache-loader",
        ShellCacheLoaderEvents.Forgot({ brainIds: [BRAIN_A] })
      );

      assert.deepStrictEqual(forgetOf(s.root), []);
    })
  );
});

describe("loading and keeping the cached shells", () => {
  it.effect("hands the stored shells to the owner, less the refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellCacheLoaderNoDeps, {
        forget: [BRAIN_B],
      });
      const attic = cachedOf(BRAIN_A, CACHED_SIDEBAR);

      s.shared(CachedShells, [])
        .expectExact(LoadCachedShells.make())
        .resolve(LoadCachedShells, [attic, cachedOf(BRAIN_B, CACHED_SIDEBAR)])
        .sent(
          CachedShells,
          CachedShellsMessage.LoadedShells({ shells: [attic] })
        );

      assert.deepStrictEqual(s.current.subscriptions(), [
        'shell-cache/forget:"brain-cellar"',
      ]);

      s.subscription(
        'shell-cache/forget:"brain-cellar"',
        ShellCacheLoaderMessage.AskedForget({ brainIds: [BRAIN_B] })
      )
        .sent(
          CachedShells,
          CachedShellsMessage.ForgotShells({ brainIds: [BRAIN_B] })
        )
        .expectExact(ForgetShells.make({ brainIds: [BRAIN_B] }))
        .resolve(ForgetShells, Component.noop)
        .emitted(ShellCacheLoaderEvents.Forgot({ brainIds: [BRAIN_B] }))
        .props({ forget: [] });

      assert.deepStrictEqual(s.current.subscriptions(), []);
    })
  );

  it.effect("writes each live sidebar, the latest last", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellCacheKeeperNoDeps, {
        brainId: BRAIN_A,
      });
      const first = cachedOf(BRAIN_A, CACHED_SIDEBAR, 1);
      const second = cachedOf(BRAIN_A, LIVE_SIDEBAR, 2);

      s.shared(CachedShells, [])
        .loaded("sidebar", viewOf(CACHED_SIDEBAR))
        .expectExact(
          KeepShell.make({ brainId: BRAIN_A, sidebar: CACHED_SIDEBAR })
        )
        .loaded("sidebar", viewOf(LIVE_SIDEBAR))
        .expectExact(
          KeepShell.make({ brainId: BRAIN_A, sidebar: CACHED_SIDEBAR })
        )
        .resolve(KeepShell, first)
        .sent(CachedShells, CachedShellsMessage.KeptShell({ shell: first }))
        .expectExact(
          KeepShell.make({ brainId: BRAIN_A, sidebar: LIVE_SIDEBAR })
        )
        .resolve(KeepShell, second)
        .sent(CachedShells, CachedShellsMessage.KeptShell({ shell: second }))
        .expectExact();
    })
  );
});
