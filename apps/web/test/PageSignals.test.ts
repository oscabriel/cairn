import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { RunActivity } from "@cairn/domain/Types";
import type {
  ShellSidebar,
  SidebarRequest,
} from "@cairn/domain/views/ShellSidebarView";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { Component, Head } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Story } from "effect/ui/testing";

import { BrowserSignals } from "../src/domain/BrowserSignals.ts";
import type { TabPresence } from "../src/domain/BrowserSignals.ts";
import type { Sounds } from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import {
  ArmChime,
  BASE_ICON_HREF,
  badgeSvg,
  CloseThreadNotifications,
  faviconHrefOf,
  makePlayChime,
  makeShowAttention,
  PageSignalsMessage,
  PageSignalsNoDeps,
  PlayChime,
  SharePresence,
  ShowAttention,
  titleOf,
} from "../src/features/shell/PageSignals.ts";
import { AT, BRAIN_A, PROJECT, THREAD, viewOf } from "./Fixtures.ts";

const CHILD = ThreadId.make("thread-seedlings");

const HERB = ThreadId.make("thread-herbs");

const SHED = ProjectId.make("project-shed");

const SHED_THREAD = ThreadId.make("thread-shed");

const runOf = (activity: RunActivity) => ({
  activity,
  runId: Option.none(),
  errorClass: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

const requestOf = (id: string, threadId: ThreadId): SidebarRequest => ({
  approvalId: ApprovalId.make(id),
  threadId,
  rootThreadId: THREAD,
  kind: "tool_gate",
});

const sidebarOf = (
  fields: {
    readonly garden?: RunActivity;
    readonly shed?: RunActivity;
    readonly requests?: ReadonlyArray<SidebarRequest>;
  } = {}
): ShellSidebar =>
  shellSidebarOf({
    projects: [
      {
        projectId: PROJECT,
        title: "Garden",
        root: "/home/garden",
        isScratch: false,
        projectThreadId: Option.some(THREAD),
        earlierThreadIds: [],
      },
      {
        projectId: SHED,
        title: "Shed",
        root: "/home/shed",
        isScratch: false,
        projectThreadId: Option.some(SHED_THREAD),
        earlierThreadIds: [],
      },
    ],
    threads: [
      {
        threadId: THREAD,
        projectId: PROJECT,
        lineage: Option.none(),
        title: Option.some("Garden planner"),
        model: Option.none(),
        run: runOf(fields.garden ?? "idle"),
        requestedAt: AT,
      },
      {
        threadId: CHILD,
        projectId: PROJECT,
        lineage: Option.some({
          parentThreadId: THREAD,
          rootThreadId: THREAD,
          relation: "subagent",
        }),
        title: Option.some("Seedlings"),
        model: Option.none(),
        run: runOf("idle"),
        requestedAt: AT,
      },
      {
        threadId: HERB,
        projectId: PROJECT,
        lineage: Option.none(),
        title: Option.none(),
        model: Option.none(),
        run: runOf("idle"),
        requestedAt: AT,
      },
      {
        threadId: SHED_THREAD,
        projectId: SHED,
        lineage: Option.none(),
        title: Option.some("Shed"),
        model: Option.none(),
        run: runOf(fields.shed ?? "idle"),
        requestedAt: AT,
      },
    ],
    requests: fields.requests ?? [],
    goals: [],
  });

const ASKING = sidebarOf({ requests: [requestOf("approval-water", CHILD)] });

const threadRoute = (threadId: ThreadId) =>
  Route.Thread({ brainId: BRAIN_A, threadId });

const SETTINGS = Route.Settings({ brainId: BRAIN_A });

const propsOf = (route: Route, sounds: Sounds = "off") => ({
  route,
  activeProject: Option.some(PROJECT),
  sounds,
});

const presenceOf = (
  threadId: Option.Option<ThreadId>,
  fields: { readonly visible?: boolean; readonly chimes?: boolean } = {}
): TabPresence => ({
  visible: fields.visible ?? true,
  threadId,
  chimes: fields.chimes ?? false,
});

const fakeBrowser = (others: ReadonlyArray<TabPresence> = []) => {
  const calls: Array<string> = [];
  const record = (call: string) =>
    Effect.sync(() => {
      calls.push(call);
    });

  return {
    calls,
    layer: Layer.succeed(
      BrowserSignals,
      BrowserSignals.of({
        showIcon: (href) => record(`icon ${href}`),
        showBadge: (count) => record(`badge ${String(count)}`),
        closeNotifications: (tag) => record(`close ${tag}`),
        sharePresence: () => Effect.void,
        otherTabs: Effect.succeed(others),
        armSound: (on) => record(`arm ${String(on)}`),
        playTone: (kind) => record(`tone ${kind}`),
      })
    ),
  };
};

const pageKeyOf = (keys: ReadonlyArray<string>): string =>
  Option.getOrThrow(
    Option.fromUndefinedOr(
      keys.find((key) => key.startsWith("page-signals/page:"))
    )
  );

describe("the tab title", () => {
  it("names the thread and its project, with the needs-you count in front", () => {
    assert.deepStrictEqual(
      [
        titleOf(Option.some(ASKING), threadRoute(CHILD), Option.none()),
        titleOf(Option.some(ASKING), threadRoute(THREAD), Option.none()),
        titleOf(Option.some(sidebarOf()), threadRoute(HERB), Option.none()),
        titleOf(
          Option.some(sidebarOf()),
          Route.BrainHome({ brainId: BRAIN_A }),
          Option.some(SHED)
        ),
        titleOf(Option.some(sidebarOf()), SETTINGS, Option.none()),
        titleOf(Option.none(), threadRoute(THREAD), Option.none()),
      ],
      [
        "(1) Seedlings · Garden · Cairn",
        "(1) Garden · Cairn",
        "Untitled thread · Garden · Cairn",
        "Shed · Cairn",
        "Settings · Cairn",
        "Cairn",
      ]
    );
  });
});

describe("the favicon", () => {
  it("draws the count on the icon, and the plain icon when nothing waits", () => {
    assert.include(badgeSvg(3), ">3</text>");
    assert.include(badgeSvg(12), ">9+</text>");
    assert.strictEqual(faviconHrefOf(0), BASE_ICON_HREF);
    assert.strictEqual(
      decodeURIComponent(faviconHrefOf(2).replace("data:image/svg+xml,", "")),
      badgeSvg(2)
    );
  });

  it.effect("shows the count on the favicon and the app badge", () =>
    Effect.gen(function* () {
      const browser = fakeBrowser();
      const show = yield* makeShowAttention.pipe(Effect.provide(browser.layer));

      yield* show({ count: 2 });
      yield* show({ count: 0 });

      assert.deepStrictEqual(browser.calls, [
        `icon ${faviconHrefOf(2)}`,
        "badge 2",
        `icon ${BASE_ICON_HREF}`,
        "badge 0",
      ]);
    })
  );
});

describe("the page's signals", () => {
  it.effect(
    "a sidebar change sets the title and the badge, and answering the request clears the badge",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          PageSignalsNoDeps,
          propsOf(threadRoute(CHILD))
        );

        s.loaded("sidebar", viewOf(ASKING)).expectExact(
          ShowAttention.make({ count: 1 }),
          CloseThreadNotifications.make({ tag: THREAD }),
          SharePresence.make({ presence: presenceOf(Option.some(CHILD)) })
        );

        assert.deepStrictEqual(Story.head(s.current), [
          Head.title("(1) Seedlings · Garden · Cairn"),
        ]);

        s.resolve(ShowAttention, Component.noop)
          .resolve(CloseThreadNotifications, Component.noop)
          .resolve(SharePresence, Component.noop)
          .loaded("sidebar", viewOf(sidebarOf()))
          .expectExact(ShowAttention.make({ count: 0 }))
          .resolve(ShowAttention, Component.noop);

        assert.deepStrictEqual(Story.head(s.current), [
          Head.title("Seedlings · Garden · Cairn"),
        ]);
      })
  );

  it.effect(
    "opening a thread closes its notifications, and a hidden page leaves them",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PageSignalsNoDeps, propsOf(SETTINGS));

        s.loaded("sidebar", viewOf(sidebarOf()))
          .resolve(ShowAttention, Component.noop)
          .resolve(SharePresence, Component.noop)
          .props(propsOf(threadRoute(CHILD)));

        s.subscription(
          pageKeyOf(s.current.subscriptions()),
          PageSignalsMessage.ChangedPage()
        )
          .expectExact(
            CloseThreadNotifications.make({ tag: THREAD }),
            SharePresence.make({ presence: presenceOf(Option.some(CHILD)) })
          )
          .resolve(CloseThreadNotifications, Component.noop)
          .resolve(SharePresence, Component.noop)
          .visibility(false)
          .expectExact(
            SharePresence.make({
              presence: presenceOf(Option.some(CHILD), { visible: false }),
            })
          )
          .resolve(SharePresence, Component.noop)
          .props(propsOf(threadRoute(SHED_THREAD)));

        s.subscription(
          pageKeyOf(s.current.subscriptions()),
          PageSignalsMessage.ChangedPage()
        )
          .expectExact(
            SharePresence.make({
              presence: presenceOf(Option.some(SHED_THREAD), {
                visible: false,
              }),
            })
          )
          .resolve(SharePresence, Component.noop)
          .visibility(true)
          .expectExact(
            CloseThreadNotifications.make({ tag: SHED_THREAD }),
            SharePresence.make({
              presence: presenceOf(Option.some(SHED_THREAD)),
            })
          )
          .resolve(CloseThreadNotifications, Component.noop)
          .resolve(SharePresence, Component.noop);
      })
  );

  it.effect(
    "asks for a tone when a thread finishes or asks, only with Sounds on",
    () =>
      Effect.gen(function* () {
        const on = yield* HtmlScene.make(
          PageSignalsNoDeps,
          propsOf(SETTINGS, "on")
        );

        on.loaded("sidebar", viewOf(sidebarOf({ garden: "working" })))
          .resolve(ShowAttention, Component.noop)
          .resolve(SharePresence, Component.noop)
          .resolve(ArmChime, Component.noop)
          .loaded("sidebar", viewOf(sidebarOf({ shed: "working" })))
          .expectExact(
            PlayChime.make({
              kind: "finished",
              threadIds: [THREAD],
              here: presenceOf(Option.none(), { chimes: true }),
            })
          )
          .resolve(PlayChime, Component.noop)
          .loaded(
            "sidebar",
            viewOf(
              sidebarOf({ requests: [requestOf("approval-water", CHILD)] })
            )
          )
          .expectExact(
            ShowAttention.make({ count: 1 }),
            PlayChime.make({
              kind: "asked",
              threadIds: [CHILD, THREAD, SHED_THREAD],
              here: presenceOf(Option.none(), { chimes: true }),
            })
          )
          .resolve(ShowAttention, Component.noop)
          .resolve(PlayChime, Component.noop);

        const off = yield* HtmlScene.make(
          PageSignalsNoDeps,
          propsOf(SETTINGS, "off")
        );

        off
          .loaded("sidebar", viewOf(sidebarOf({ garden: "working" })))
          .resolve(ShowAttention, Component.noop)
          .resolve(SharePresence, Component.noop)
          .loaded("sidebar", viewOf(ASKING))
          .expectExact(ShowAttention.make({ count: 1 }))
          .resolve(ShowAttention, Component.noop);
      })
  );
});

describe("the tone", () => {
  it.effect("plays once for two completions inside 1.5 s", () =>
    Effect.gen(function* () {
      const browser = fakeBrowser();
      const play = yield* makePlayChime.pipe(Effect.provide(browser.layer));
      const here = presenceOf(Option.none(), { visible: false, chimes: true });

      yield* play({ kind: "finished", threadIds: [THREAD], here });
      yield* TestClock.adjust("1 second");
      yield* play({ kind: "finished", threadIds: [SHED_THREAD], here });
      yield* TestClock.adjust("600 millis");
      yield* play({ kind: "asked", threadIds: [THREAD], here });

      assert.deepStrictEqual(browser.calls, ["tone finished", "tone asked"]);
    })
  );

  it.effect("never plays for a thread a visible tab on this device shows", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<
        readonly [TabPresence, ReadonlyArray<TabPresence>]
      > = [
        [presenceOf(Option.some(THREAD), { chimes: true }), []],
        [
          presenceOf(Option.none(), { visible: false, chimes: true }),
          [presenceOf(Option.some(CHILD))],
        ],
        [
          presenceOf(Option.none(), { visible: false, chimes: true }),
          [presenceOf(Option.some(SHED_THREAD), { chimes: true })],
        ],
        [
          presenceOf(Option.some(SHED_THREAD), {
            visible: false,
            chimes: true,
          }),
          [presenceOf(Option.some(SHED_THREAD), { visible: false })],
        ],
      ];
      const heard = yield* Effect.forEach(cases, ([here, others]) =>
        Effect.gen(function* () {
          const browser = fakeBrowser(others);
          const play = yield* makePlayChime.pipe(Effect.provide(browser.layer));

          yield* play({ kind: "asked", threadIds: [CHILD, THREAD], here });

          return browser.calls;
        })
      );

      assert.deepStrictEqual(heard, [[], [], [], ["tone asked"]]);
    })
  );
});
