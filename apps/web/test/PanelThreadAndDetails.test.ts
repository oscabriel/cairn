import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import {
  OpenBeside,
  openBesideRequest,
} from "../src/features/thread/OpenBeside.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  PanelResize,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
  SideThread,
} from "../src/features/thread/SidePanel.ts";
import type { SidePanelProps } from "../src/features/thread/SidePanel.ts";
import {
  SideThreadEvents,
  SideThreadMessage,
  SideThreadNoDeps,
} from "../src/features/thread/SideThread.ts";
import {
  contextWindowOf,
  ThreadDetailsEvents,
  ThreadDetailsNoDeps,
} from "../src/features/thread/ThreadDetails.ts";
import {
  keysReachView,
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type { TranscriptWindow } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NO_STEPS,
  PROJECT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const CHILD = ThreadId.make("thread-beds");

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const placedProps = (
  root: Locator.Node,
  component: unknown
): ReadonlyArray<unknown> =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") && node.component === component
      ? [node.props]
      : []
  );

const CHILD_TITLE = "Measure the beds";

const ROOT = "/home/gardener/garden";

const childLine = {
  threadId: CHILD,
  thread: threadRecord({
    title: Option.some(CHILD_TITLE),
    lineage: Option.some({
      parentThreadId: THREAD,
      rootThreadId: THREAD,
      relation: "subagent",
    }),
    run: {
      activity: "working",
      runId: Option.none(),
      errorClass: Option.none(),
      errorDetail: Option.none(),
      startedAt: Option.none(),
      endedAt: Option.none(),
    },
  }),
};

const parentDetail = detailOf(threadRecord(), { children: [childLine] });

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const ASKED: TranscriptWindow = {
  entriesOffset: 0,
  activeEntries: 1,
  items: [
    {
      offset: 0,
      entryId: 1,
      kind: "cairn.user",
      role: "user",
      from: "user",
      content: [{ role: "user", content: "Measure the beds", timestamp: 0 }],
      data: null,
      truncated: false,
    },
  ],
};

const asked = (threadId: ThreadId): TranscriptState =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId }), {
    _tag: "Snapshot",
    window: ASKED,
  });

const measured = (
  threadId: ThreadId,
  usedTokens: number,
  windowTokens: number | null,
  compactAt: number | null
): TranscriptState =>
  applyEvent(asked(threadId), {
    _tag: "Live",
    delta: { _tag: "Context", usedTokens, windowTokens, compactAt },
  });

const button = (name: string) => HtmlLocator.role("button", { name });

const tab = (name: string) => HtmlLocator.role("tab", { name });

const panelProps: SidePanelProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  root: Option.some(ROOT),
  initial: "none",
  keys: "page",
  escapeHeld: false,
  hasComposer: true,
};

const REQUESTS = `panel-requests:"${THREAD}"`;

const requested = (request: PanelRequest) =>
  SidePanelMessage.GotRequest({ request });

const threadTab = PanelTab.Thread({ threadId: CHILD, title: CHILD_TITLE });

describe("opening a subagent beside its parent", () => {
  it.effect(
    "asks the parent's side panel for the child's tab from a subagent row and keeps the parent in the main column",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", parentDetail)
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", asked(THREAD))
          .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
          .expect(Locator.attr("data-slot", "subagent-row"))
          .toHaveCount(1)
          .click(button(`Open ${CHILD_TITLE} beside`))
          .expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: PanelRequest.Open({ tab: threadTab }),
        });

        s.resolve(RequestPanel, Component.noop)
          .click(Locator.attr("data-slot", "subagent-row"))
          .emitted(ThreadViewEvents.OpenedThread({ threadId: CHILD }));
      })
  );

  it.effect("offers Open beside on each subagent in the Work tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS).loaded("detail", parentDetail);

      assert.deepStrictEqual(
        Scene.children(s.view, OpenBeside).map((child) => child.props),
        [{ threadId: THREAD, child: CHILD, title: CHILD_TITLE }]
      );
    })
  );

  it.effect("sends its request to the panel of the thread that shows it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OpenBeside, {
        threadId: THREAD,
        child: CHILD,
        title: CHILD_TITLE,
      });

      s.click(button(`Open ${CHILD_TITLE} beside`)).expectExact(RequestPanel);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        threadId: THREAD,
        request: openBesideRequest(CHILD, CHILD_TITLE),
      });

      s.resolve(RequestPanel, Component.noop);
    })
  );

  it.effect(
    "shows the child as a tab named for it, and sends Open in main view up as a navigation",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SidePanelNoDeps, panelProps);

        s.subscription(
          REQUESTS,
          requested(PanelRequest.Open({ tab: threadTab }))
        )
          .expect(tab(CHILD_TITLE))
          .toHaveAttribute("aria-selected", "true")
          .expect(Locator.attr("data-slot", "thread-panel"))
          .toHaveAttribute("data-panel", "thread")
          .expectMount(PanelResize());

        assert.deepStrictEqual(placedProps(s.root, SideThread), [
          { brainId: BRAIN_A, threadId: CHILD, title: CHILD_TITLE },
        ]);

        s.childEmit(
          SideThread,
          `${THREAD}:thread:${CHILD}`,
          SideThreadEvents.OpenedThread({ threadId: CHILD })
        ).emitted(SidePanelEvents.OpenedThread({ threadId: CHILD }));
      })
  );
});

describe("the child's view beside its parent", () => {
  const sidebar = viewOf(
    shellSidebarOf({
      projects: [
        {
          projectId: PROJECT,
          title: "Garden",
          root: ROOT,
          isScratch: false,
          projectThreadId: Option.some(THREAD),
          earlierThreadIds: [],
        },
        {
          projectId: ProjectId.make("project-shed"),
          title: "Shed",
          root: "/home/gardener/shed",
          isScratch: false,
          projectThreadId: Option.none(),
          earlierThreadIds: [],
        },
      ],
      threads: [],
      requests: [],
      goals: [],
      visits: [],
    })
  );

  it.effect(
    "mounts the child's thread view on the panel's keyboard scope, in its project's folder, once the settings are read",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SideThreadNoDeps, {
          brainId: BRAIN_A,
          threadId: CHILD,
          title: CHILD_TITLE,
        });

        s.loaded("detail", detailOf(childLine.thread))
          .loaded("sidebar", sidebar)
          .expect(Locator.text("Opening the thread"))
          .toExist();

        expect(Scene.children(s.view, ThreadViewNoDeps)).toHaveLength(0);

        s.subscription(
          "side-thread-settings",
          SideThreadMessage.GotSettings({
            settings: { ...DEFAULT_SETTINGS, toolVisibility: "hideAll" },
          })
        );

        const [mounted] = Scene.children(s.view, ThreadViewNoDeps);

        expect(mounted?.props).toStrictEqual({
          brainId: BRAIN_A,
          threadId: CHILD,
          sendShortcut: DEFAULT_SETTINGS.sendShortcut,
          followUp: DEFAULT_SETTINGS.followUp,
          timestampFormat: DEFAULT_SETTINGS.timestampFormat,
          toolVisibility: "hideAll",
          panel: "none",
          keyboardScope: "panel",
          overlayActive: false,
          isProjectThread: false,
          projectRoot: Option.some(ROOT),
        });

        s.click(button(`Open ${CHILD_TITLE} in the main view`)).emitted(
          SideThreadEvents.OpenedThread({ threadId: CHILD })
        );
      })
  );

  it.effect(
    "draws no header, side panel or Open beside of its own in the panel",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, {
          ...threadProps,
          keyboardScope: "panel",
        });

        s.loaded("detail", parentDetail)
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", asked(THREAD))
          .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
          .expect(Locator.attr("data-slot", "subagent-row"))
          .toHaveCount(1)
          .expect(Locator.attr("data-slot", "thread-header"))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "subagent-beside"))
          .toBeAbsent();

        expect(Scene.children(s.view, SidePanelNoDeps)).toHaveLength(0);
      })
  );

  const focusTree = () => {
    const parent = document.createElement("div");
    const child = document.createElement("div");
    const childField = document.createElement("textarea");
    const parentField = document.createElement("textarea");
    parent.dataset.slot = "thread-view";
    parent.dataset.thread = THREAD;
    child.dataset.slot = "thread-view";
    child.dataset.thread = CHILD;
    child.append(childField);
    parent.append(parentField, child);

    return { childField, parentField };
  };

  const pageView = { ...threadProps, threadId: THREAD };

  const besideView = {
    ...threadProps,
    threadId: CHILD,
    keyboardScope: "panel",
  } as const;

  it("leaves the parent's keys to the parent while nothing or the parent holds the focus", () => {
    const { parentField } = focusTree();

    expect(keysReachView(pageView, null)).toBeTruthy();
    expect(keysReachView(besideView, null)).toBeFalsy();
    expect(keysReachView(pageView, parentField)).toBeTruthy();
    expect(keysReachView(besideView, parentField)).toBeFalsy();
  });

  it("hands the keys to the child beside while its view holds the focus", () => {
    const { childField } = focusTree();

    expect(keysReachView(pageView, childField)).toBeFalsy();
    expect(keysReachView(besideView, childField)).toBeTruthy();
  });
});

describe("the thread details tab", () => {
  it("reads the context numbers with the auto-compaction mark", () => {
    const shown = contextWindowOf({
      usedTokens: 164_000,
      windowTokens: Option.some(200_000),
      compactAt: Option.some(150_000),
    });

    expect(shown.percent).toStrictEqual(Option.some(82));
    expect(shown.tone).toBe("warning");
    expect(shown.value).toBe("164,000 / 200,000 tokens");
    expect(shown.compactPercent).toStrictEqual(Option.some(75));
  });

  it("reads the tokens alone while the window is unknown", () => {
    const windowless = contextWindowOf({
      usedTokens: 4200,
      windowTokens: Option.none(),
      compactAt: Option.some(150_000),
    });

    expect(windowless.percent).toStrictEqual(Option.none());
    expect(windowless.compactPercent).toStrictEqual(Option.none());
    expect(windowless.value).toBe("4,200 tokens");
  });

  it("marks no threshold that sits at or past the window", () => {
    expect(
      contextWindowOf({
        usedTokens: 10,
        windowTokens: Option.some(100),
        compactAt: Option.some(100),
      }).compactPercent
    ).toStrictEqual(Option.none());
  });

  it.effect(
    "lists the branch, the children and the context numbers, and opens a child beside",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadDetailsNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
          root: Option.some(ROOT),
        });

        s.loaded(
          "detail",
          detailOf(
            threadRecord({
              workspace: {
                _tag: "GitWorktree",
                baseRef: "main",
                branch: Option.some("cairn/beds"),
                path: Option.some("/home/gardener/worktrees/beds"),
              },
            }),
            { children: [childLine] }
          )
        )
          .loaded("transcript", measured(THREAD, 182_000, 200_000, 150_000))
          .expect(Locator.text("cairn/beds"))
          .toExist()
          .expect(Locator.text("Worktree from main"))
          .toExist()
          .expect(Locator.text("/home/gardener/worktrees/beds"))
          .toExist()
          .expect(Locator.text("$0.03"))
          .toExist()
          .expect(Locator.attr("data-child", CHILD))
          .toHaveText(/Measure the beds/u)
          .expect(Locator.attr("data-slot", "details-context"))
          .toHaveAttributes({
            "data-tone": "critical",
            "aria-valuenow": "91",
            "aria-valuetext": "182,000 / 200,000 tokens",
          })
          .expect(Locator.attr("data-slot", "context-tokens"))
          .toHaveText("182,000 / 200,000 tokens")
          .expect(Locator.attr("data-slot", "compact-mark"))
          .toHaveAttribute("style", "left:75%")
          .expect(Locator.attr("data-slot", "compact-at"))
          .toHaveText("Compacts automatically at 150,000 tokens.");

        assert.deepStrictEqual(
          Scene.children(s.view, OpenBeside).map((child) => child.props),
          [{ threadId: THREAD, child: CHILD, title: CHILD_TITLE }]
        );

        s.click(button(CHILD_TITLE)).emitted(
          ThreadDetailsEvents.OpenedThread({ threadId: CHILD })
        );
      })
  );

  it.effect("says when the context has not been measured yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadDetailsNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        root: Option.some(ROOT),
      });

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("transcript", asked(THREAD))
        .expect(Locator.text("Measured after the next response."))
        .toExist()
        .expect(Locator.text("No branch"))
        .toExist()
        .expect(Locator.text(ROOT))
        .toExist()
        .expect(Locator.text("No subagents."))
        .toExist();
    })
  );

  it.effect(
    "opens from the header's context meter and keeps a way in on a narrow header",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", measured(THREAD, 82_000, 200_000, 150_848))
          .expectMount(ObserveList({ id: `transcript-${THREAD}` }));

        const toggle = Locator.attr("data-slot", "details-toggle");
        const meter = Locator.attr("data-slot", "context-meter");

        s.expect(toggle)
          .toHaveAttribute("aria-label", "Thread details")
          .expect(
            Locator.and(meter, Locator.className("@max-sm/header:hidden"))
          )
          .toExist()
          .expect(
            Locator.inside(
              toggle,
              Locator.and(
                Locator.attr("title", "Thread details"),
                Locator.className("@sm/header:hidden")
              )
            )
          )
          .toExist()
          .click(toggle)
          .expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: PanelRequest.Toggle({ tab: PanelTab.Details() }),
        });

        s.resolve(RequestPanel, Component.noop);
      })
  );

  it.effect("shows Details as a side panel tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SidePanelNoDeps, panelProps);

      s.subscription(
        REQUESTS,
        requested(PanelRequest.Toggle({ tab: PanelTab.Details() }))
      )
        .expect(tab("Details"))
        .toHaveAttribute("aria-selected", "true")
        .expect(Locator.attr("data-slot", "thread-panel"))
        .toHaveAttribute("data-panel", "details")
        .expectMount(PanelResize());

      assert.deepStrictEqual(
        Scene.children(s.view, ThreadDetailsNoDeps).map((child) => child.props),
        [{ brainId: BRAIN_A, threadId: THREAD, root: Option.some(ROOT) }]
      );

      s.childEmit(
        ThreadDetailsNoDeps,
        `${THREAD}:details`,
        ThreadDetailsEvents.OpenedThread({ threadId: CHILD })
      ).emitted(SidePanelEvents.OpenedThread({ threadId: CHILD }));
    })
  );
});
