import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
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
  pageSignalCommands,
  PlayChime,
  SharePresence,
  ShowAttention,
  signalsOf,
  titleOf,
} from "../src/features/shell/PageSignals.ts";
import type {
  Chime,
  PageSignalsModel,
} from "../src/features/shell/PageSignals.ts";
import { AT, BRAIN_A, BRAIN_B, PROJECT, THREAD, viewOf } from "./Fixtures.ts";

const CHILD = ThreadId.make("thread-seedlings");

const HERB = ThreadId.make("thread-herbs");

const ECHO = ThreadId.make("thread-garden-echo");

const EARLIER = ThreadId.make("thread-garden-earlier");

const SHED = ProjectId.make("project-shed");

const SHED_THREAD = ThreadId.make("thread-shed");

const runOf = (activity: RunActivity) => ({
  activity,
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

const requestOf = (
  id: string,
  threadId: ThreadId,
  rootThreadId: ThreadId = THREAD
): SidebarRequest => ({
  approvalId: ApprovalId.make(id),
  threadId,
  rootThreadId,
  kind: "tool_gate",
});

const topLevel = (
  threadId: ThreadId,
  projectId: ProjectId,
  title: Option.Option<string>,
  activity: RunActivity
) => ({
  threadId,
  projectId,
  lineage: Option.none(),
  title,
  model: Option.none(),
  run: runOf(activity),
  requestedAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
});

const sidebarOf = (
  fields: {
    readonly garden?: RunActivity;
    readonly child?: RunActivity;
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
        earlierThreadIds: [EARLIER],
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
      topLevel(
        THREAD,
        PROJECT,
        Option.some("Garden planner"),
        fields.garden ?? "idle"
      ),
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
        run: runOf(fields.child ?? "idle"),
        requestedAt: AT,
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      },
      topLevel(HERB, PROJECT, Option.none(), "idle"),
      topLevel(ECHO, PROJECT, Option.some("Garden"), "idle"),
      topLevel(EARLIER, PROJECT, Option.some("Old planner"), "idle"),
      topLevel(SHED_THREAD, SHED, Option.some("Shed"), fields.shed ?? "idle"),
    ],
    requests: fields.requests ?? [],
    goals: [],
    visits: [],
  });

const ASKING = sidebarOf({ requests: [requestOf("approval-water", CHILD)] });

const threadRoute = (threadId: ThreadId) =>
  Route.Thread({ brainId: BRAIN_A, threadId, approvalId: Option.none() });

const SETTINGS = Route.Settings({ brainId: BRAIN_A });

const propsOf = (route: Route, sounds: Sounds = "off") => ({
  brainId: BRAIN_A,
  route,
  activeProject: Option.some(PROJECT),
  openThread:
    route._tag === "Thread" ? Option.some(route.threadId) : Option.none(),
  sounds,
});

const presenceOf = (
  threadId: Option.Option<ThreadId>,
  fields: {
    readonly brainId?: BrainId;
    readonly visible?: boolean;
    readonly chimes?: boolean;
  } = {}
): TabPresence => ({
  brainId: fields.brainId ?? BRAIN_A,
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
        armChime: (on) => record(`arm ${String(on)}`),
        playChime: (kind) => record(`chime ${kind}`),
      })
    ),
  };
};

const FIRST_MODEL: PageSignalsModel = {
  visible: true,
  shownCount: Option.none(),
  closedFor: Option.none(),
  presence: Option.none(),
  armed: false,
  attention: Option.none(),
};

const effectOf = (
  command: ReturnType<typeof signalsOf>[1][number]
): Effect.Effect<
  unknown,
  never,
  | ShowAttention
  | CloseThreadNotifications
  | SharePresence
  | ArmChime
  | PlayChime
> => command.effect;

const chimesHeard = (
  props: ReturnType<typeof propsOf>,
  sidebars: ReadonlyArray<ShellSidebar>,
  others: ReadonlyArray<TabPresence> = []
) =>
  Effect.gen(function* () {
    const browser = fakeBrowser(others);
    let [model, commands] = signalsOf(FIRST_MODEL, props, Option.none());

    for (const sidebar of sidebars) {
      [model, commands] = signalsOf(model, props, Option.some(sidebar));
    }

    yield* Effect.forEach(commands, effectOf).pipe(
      Effect.provide(pageSignalCommands.pipe(Layer.provide(browser.layer)))
    );

    return browser.calls.filter((call) => call.startsWith("chime"));
  });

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
        titleOf(Option.some(sidebarOf()), threadRoute(EARLIER), Option.none()),
        titleOf(Option.some(sidebarOf()), threadRoute(HERB), Option.none()),
        titleOf(Option.some(sidebarOf()), threadRoute(ECHO), Option.none()),
        titleOf(
          Option.some(sidebarOf()),
          Route.BrainHome({ brainId: BRAIN_A }),
          Option.some(SHED)
        ),
        titleOf(Option.some(sidebarOf()), SETTINGS, Option.none()),
        titleOf(
          Option.some(sidebarOf()),
          Route.Scheduled({ brainId: BRAIN_A }),
          Option.none()
        ),
        titleOf(Option.none(), threadRoute(THREAD), Option.none()),
      ],
      [
        "(1) Seedlings · Garden · Cairn",
        "(1) Garden · Cairn",
        "Garden · Cairn",
        "Untitled thread · Garden · Cairn",
        "Garden · Cairn",
        "Shed · Cairn",
        "Settings · Cairn",
        "Scheduled · Cairn",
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
    "asks for a chime when a thread finishes or asks, only with Sounds on, and disarms when Sounds goes off",
    () =>
      Effect.gen(function* () {
        const here = presenceOf(Option.none(), { chimes: true });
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
              chimes: [{ kind: "finished", threadIds: [THREAD] }],
              here,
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
              chimes: [
                { kind: "asked", threadIds: [CHILD, THREAD] },
                { kind: "finished", threadIds: [SHED_THREAD] },
              ],
              here,
            })
          )
          .resolve(ShowAttention, Component.noop)
          .resolve(PlayChime, Component.noop)
          .props(propsOf(SETTINGS, "off"));

        on.subscription(
          pageKeyOf(on.current.subscriptions()),
          PageSignalsMessage.ChangedPage()
        )
          .expectExact(
            SharePresence.make({ presence: presenceOf(Option.none()) }),
            ArmChime.make({ on: false })
          )
          .resolve(SharePresence, Component.noop)
          .resolve(ArmChime, Component.noop);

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

const finished = (threadId: ThreadId): ReadonlyArray<Chime> => [
  { kind: "finished", threadIds: [threadId] },
];

describe("the open thread", () => {
  it("counts the project thread the brain's home shows as open", () => {
    const [, commands] = signalsOf(
      FIRST_MODEL,
      {
        ...propsOf(Route.BrainHome({ brainId: BRAIN_A })),
        openThread: Option.some(THREAD),
      },
      Option.some(sidebarOf())
    );

    assert.deepStrictEqual(
      commands.map((command) => [command.name, command.args]),
      [
        ShowAttention.make({ count: 0 }),
        CloseThreadNotifications.make({ tag: THREAD }),
        SharePresence.make({ presence: presenceOf(Option.some(THREAD)) }),
      ].map((command) => [command.name, command.args])
    );
  });
});

describe("the chime", () => {
  it.effect("plays once for two completions inside 1.5 s", () =>
    Effect.gen(function* () {
      const browser = fakeBrowser();
      const play = yield* makePlayChime.pipe(Effect.provide(browser.layer));
      const here = presenceOf(Option.none(), { visible: false, chimes: true });
      yield* play({ chimes: finished(THREAD), here });
      yield* TestClock.adjust("1 second");
      yield* play({ chimes: finished(SHED_THREAD), here });
      yield* TestClock.adjust("600 millis");
      yield* play({
        chimes: [{ kind: "asked", threadIds: [THREAD] }],
        here,
      });

      assert.deepStrictEqual(browser.calls, ["chime finished", "chime asked"]);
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

          yield* play({
            chimes: [{ kind: "asked", threadIds: [CHILD, THREAD] }],
            here,
          });

          return browser.calls;
        })
      );

      assert.deepStrictEqual(heard, [[], [], [], ["chime asked"]]);
    })
  );

  it.effect(
    "a hidden tab leaves the chime only to a visible tab on the same brain that plays it",
    () =>
      Effect.gen(function* () {
        const here = presenceOf(Option.none(), {
          visible: false,
          chimes: true,
        });
        const cases: ReadonlyArray<ReadonlyArray<TabPresence>> = [
          [presenceOf(Option.some(SHED_THREAD), { chimes: true })],
          [presenceOf(Option.some(SHED_THREAD), { chimes: false })],
          [
            presenceOf(Option.some(SHED_THREAD), {
              brainId: BRAIN_B,
              chimes: true,
            }),
          ],
          [presenceOf(Option.some(THREAD), { brainId: BRAIN_B })],
        ];
        const heard = yield* Effect.forEach(cases, (others) =>
          Effect.gen(function* () {
            const browser = fakeBrowser(others);
            const play = yield* makePlayChime.pipe(
              Effect.provide(browser.layer)
            );

            yield* play({
              chimes: [{ kind: "asked", threadIds: [CHILD, THREAD] }],
              here,
            });

            return browser.calls;
          })
        );

        assert.deepStrictEqual(heard, [
          [],
          ["chime asked"],
          ["chime asked"],
          ["chime asked"],
        ]);
      })
  );

  it.effect(
    "a thread the user watches finishing does not silence another thread's ask in the same update",
    () =>
      Effect.gen(function* () {
        const heard = yield* chimesHeard(propsOf(threadRoute(THREAD), "on"), [
          sidebarOf({ garden: "working" }),
          sidebarOf({
            requests: [requestOf("approval-paint", SHED_THREAD, SHED_THREAD)],
          }),
        ]);

        assert.deepStrictEqual(heard, ["chime asked"]);
      })
  );

  it.effect(
    "a root's finish folds into its own ask, so the tab showing the asking subagent stays quiet",
    () =>
      Effect.gen(function* () {
        const heard = yield* chimesHeard(propsOf(threadRoute(CHILD), "on"), [
          sidebarOf({ garden: "working" }),
          ASKING,
        ]);

        assert.deepStrictEqual(heard, []);
      })
  );

  it.effect("stays quiet when a subagent's run ends", () =>
    Effect.gen(function* () {
      const heard = yield* Effect.forEach(
        [
          [sidebarOf({ child: "working" }), sidebarOf()],
          [sidebarOf({ garden: "working" }), sidebarOf()],
        ],
        (sidebars) => chimesHeard(propsOf(SETTINGS, "on"), sidebars)
      );

      assert.deepStrictEqual(heard, [[], ["chime finished"]]);
    })
  );
});
