import { ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator, Scene, TestHost } from "effect/ui/testing";

import {
  applyClientSettings,
  ClientSettings,
  DEFAULT_SETTINGS,
  MIN_PANEL_WIDTH,
} from "../src/domain/ClientSettings.ts";
import {
  FilePreviewEvents,
  FilePreviewPanelNoDeps,
} from "../src/features/thread/FilePreviewPanel.ts";
import {
  PanelRequest,
  PanelKeys,
  PanelRequests,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  CLOSED_TABS_KEPT,
  clampedWidth,
  MIN_TRANSCRIPT_WIDTH,
  SurfaceFocus,
  panelRequests,
  PanelResize,
  PanelTabNavigation,
  panelResizes,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
  tabKeyOf,
} from "../src/features/thread/SidePanel.ts";
import type { SidePanelProps } from "../src/features/thread/SidePanel.ts";
import { FocusInput } from "../src/features/thread/ThreadFindBar.ts";
import {
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  SaveClientSettings,
  SettingsNotSaved,
} from "../src/queries/ClientCommands.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NOT_ANSWERED,
  PROJECT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const ROOT = "/home/gardener/garden";

const REQUESTS = `panel-requests:"${THREAD}"`;

const panelProps: SidePanelProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  root: Option.some(ROOT),
  initial: "work",
  terminal: true,
  changes: true,
  goal: true,
  keys: "page",
  escapeHeld: false,
  hasComposer: true,
};

const fileAt = (path: string, line: Option.Option<number> = Option.none()) =>
  PanelTab.File({
    target: { path, line, column: Option.none() },
    owner: Option.none(),
  });

const opened = (tab: PanelTab) =>
  SidePanelMessage.GotRequest({ request: PanelRequest.Open({ tab }) });

const tab = (name: string) => HtmlLocator.role("tab", { name });

const tabs = HtmlLocator.role("tab");

const button = (name: string) => HtmlLocator.role("button", { name });

const panel = Locator.attr("data-slot", "thread-panel");

const changed = (
  panelShown: "none" | "work" | "goal",
  maximised = false,
  open = true,
  terminal = false
) => SidePanelEvents.Changed({ panel: panelShown, maximised, open, terminal });

const reopenKey = {
  key: "T",
  code: "KeyT",
  ctrl: true,
  shift: true,
} as const;

const withWork = Effect.gen(function* () {
  const s = yield* HtmlScene.make(SidePanelNoDeps, panelProps);

  return s.expectMount(PanelResize()).expectMount(PanelTabNavigation());
});

const withWorkAndFile = Effect.gen(function* () {
  const s = yield* withWork;

  return s
    .subscription(REQUESTS, opened(fileAt("beds/south.ts")))
    .emitted(changed("none"));
});

describe("the surface launcher", () => {
  it.effect(
    "opens Changes from the launcher and returns from the chooser without losing tabs",
    () =>
      Effect.gen(function* () {
        const s = yield* withWork;
        s.click(button("Open a surface"))
          .emitted(changed("none"))
          .expectMount(SurfaceFocus())
          .click(button("Changes"))
          .expect(tab("Changes"))
          .toHaveAttribute("aria-selected", "true")
          .click(button("Open a surface"))
          .expectMount(SurfaceFocus())
          .fireDocument("keydown", { key: "Escape" })
          .expect(tab("Changes"))
          .toHaveAttribute("aria-selected", "true")
          .expect(tabs)
          .toHaveCount(2);
      })
  );

  it.effect(
    "ignores typing, unavailable surfaces and modified keys, then opens the terminal",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SidePanelNoDeps, {
          ...panelProps,
          initial: "none",
          goal: false,
        });
        s.subscription(
          REQUESTS,
          SidePanelMessage.GotRequest({
            request: PanelRequest.ToggleVisibility(),
          })
        )
          .emitted(changed("none"))
          .expectMount(PanelResize())
          .expectMount(PanelTabNavigation())
          .expectMount(SurfaceFocus())
          .fireDocument("keydown", { key: "g" })
          .expectIgnored()
          .fireDocument("keydown", { key: "t", editable: true })
          .expectIgnored()
          .fireDocument("keydown", { key: "t", ctrl: true })
          .expectIgnored()
          .fireDocument("keydown", { key: "t", composing: true })
          .expectIgnored()
          .fireDocument("keydown", { key: "t" })
          .expectDefaultPrevented()
          .emitted(changed("none", false, true, true))
          .expect(tab("Terminal"))
          .toHaveAttribute("aria-selected", "true")
          .click(button("Hide side panel"))
          .emitted(changed("none", false, false));
      })
  );
});

describe("the side panel's tabs", () => {
  it.effect("keeps the work tab open when a file opens beside it", () =>
    Effect.gen(function* () {
      const s = yield* withWork;

      s.expect(tab("Work"))
        .toHaveAttribute("aria-selected", "true")
        .subscription(
          REQUESTS,
          opened(fileAt("beds/south.ts", Option.some(12)))
        )
        .emitted(changed("none"))
        .expect(tabs)
        .toHaveCount(2)
        .expect(tab("south.ts"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tab("Work"))
        .toHaveAttribute("aria-selected", "false")
        .expect(panel)
        .toHaveAttribute("data-panel", "file")
        .click(tab("Work"))
        .emitted(changed("work"))
        .expect(panel)
        .toHaveAttribute("data-panel", "work")
        .expect(tabs)
        .toHaveCount(2);
    })
  );

  it.effect("opens a file that is already open in its own tab again", () =>
    Effect.gen(function* () {
      const s = yield* withWorkAndFile;

      s.click(tab("Work"))
        .emitted(changed("work"))
        .subscription(
          REQUESTS,
          opened(fileAt("beds/south.ts", Option.some(40)))
        )
        .emitted(changed("none"))
        .expect(tabs)
        .toHaveCount(2)
        .expect(tab("south.ts"))
        .toHaveAttribute("aria-selected", "true");
    })
  );

  it.effect("reopens a closed tab on Cmd or Ctrl+Shift+T", () =>
    Effect.gen(function* () {
      const s = yield* withWorkAndFile;

      s.click(button("Close south.ts"))
        .emitted(changed("work"))
        .expect(tab("south.ts"))
        .toBeAbsent()
        .fireDocument("keydown", reopenKey)
        .expectDefaultPrevented()
        .emitted(changed("none"))
        .expect(tab("south.ts"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tabs)
        .toHaveCount(2);
    })
  );

  it.effect(
    "closes the active tab on Cmd or Ctrl+W and reopens the last one first",
    () =>
      Effect.gen(function* () {
        const s = yield* withWorkAndFile;

        s.fireDocument("keydown", { key: "w", code: "KeyW", ctrl: true })
          .emitted(changed("work"))
          .fireDocument("keydown", { key: "w", code: "KeyW", ctrl: true })
          .emitted(changed("none"))
          .expectMount(SurfaceFocus())
          .expect(panel)
          .toHaveAttribute("data-panel", "launcher")
          .fireDocument("keydown", reopenKey)
          .emitted(changed("work"))
          .expect(tab("Work"))
          .toExist()
          .fireDocument("keydown", reopenKey)
          .emitted(changed("none"))
          .expect(tabs)
          .toHaveCount(2);
      })
  );

  it.effect("hides every tab and restores the active one on reopen", () =>
    Effect.gen(function* () {
      const s = yield* withWorkAndFile;

      s.click(button("Hide side panel"))
        .emitted(changed("none", false, false))
        .expect(panel)
        .toBeAbsent()
        .subscription(
          REQUESTS,
          SidePanelMessage.GotRequest({
            request: PanelRequest.ToggleVisibility(),
          })
        )
        .emitted(changed("none"))
        .expectMount(PanelResize())
        .expectMount(PanelTabNavigation())
        .expect(tab("south.ts"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tabs)
        .toHaveCount(2);
    })
  );

  it.effect("toggles the work tab from a second request for it", () =>
    Effect.gen(function* () {
      const s = yield* withWork;

      s.subscription(
        REQUESTS,
        SidePanelMessage.GotRequest({
          request: PanelRequest.Toggle({ tab: PanelTab.Work() }),
        })
      )
        .emitted(changed("none", false, false))
        .expect(panel)
        .toBeAbsent();
    })
  );

  it.effect(
    "closes the active file on Escape unless the thread holds Escape",
    () =>
      Effect.gen(function* () {
        const held = yield* HtmlScene.make(SidePanelNoDeps, {
          ...panelProps,
          escapeHeld: true,
        });

        held
          .expectMount(PanelResize())
          .expectMount(PanelTabNavigation())
          .subscription(REQUESTS, opened(fileAt("beds/south.ts")))
          .emitted(changed("none"))
          .fireDocument("keydown", { key: "Escape" })
          .expectIgnored()
          .expect(tab("south.ts"))
          .toExist();

        const s = yield* withWorkAndFile;

        s.fireDocument("keydown", { key: "Escape" })
          .emitted(changed("work"))
          .expect(tab("south.ts"))
          .toBeAbsent()
          .fireDocument("keydown", { key: "Escape" })
          .expectIgnored();
      })
  );

  it.effect(
    "follows a file to another path and closes from its tab alone",
    () =>
      Effect.gen(function* () {
        const s = yield* withWorkAndFile;

        s.childEmit(
          FilePreviewPanelNoDeps,
          `${THREAD}:beds/south.ts`,
          FilePreviewEvents.Opened({
            target: {
              path: "beds",
              line: Option.none(),
              column: Option.none(),
            },
          })
        )
          .expect(tab("beds"))
          .toHaveAttribute("aria-selected", "true")
          .expect(tabs)
          .toHaveCount(2)
          .expect(button("Close file preview"))
          .toBeAbsent()
          .click(button("Close beds"))
          .emitted(changed("work"))
          .expect(tab("beds"))
          .toBeAbsent();
      })
  );

  it.effect(
    "ignores the panel keys while another surface has the keyboard",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SidePanelNoDeps, {
          ...panelProps,
          keys: "off",
        });

        s.expectMount(PanelResize())
          .expectMount(PanelTabNavigation())
          .fireDocument("keydown", { key: "w", code: "KeyW", ctrl: true })
          .expectIgnored()
          .expect(tab("Work"))
          .toExist();
      })
  );

  it.effect("hears its keys under a modal only in an overlay's thread", () =>
    Effect.gen(function* () {
      const closeUnderModal = {
        key: "w",
        code: "KeyW",
        ctrl: true,
        modal: true,
      } as const;
      const page = yield* withWork;

      page
        .fireDocument("keydown", closeUnderModal)
        .expectIgnored()
        .expect(tab("Work"))
        .toExist();

      const overlay = yield* HtmlScene.make(SidePanelNoDeps, {
        ...panelProps,
        keys: "overlay",
      });

      overlay
        .expectMount(PanelResize())
        .expectMount(PanelTabNavigation())
        .fireDocument("keydown", closeUnderModal)
        .emitted(changed("none"))
        .expectMount(SurfaceFocus())
        .expect(panel)
        .toHaveAttribute("data-panel", "launcher");
    })
  );

  it.effect(
    "merges a file that follows a link into a file already open in another tab",
    () =>
      Effect.gen(function* () {
        const s = yield* withWorkAndFile;

        s.subscription(REQUESTS, opened(fileAt("beds/north.ts")))
          .click(tab("south.ts"))
          .childEmit(
            FilePreviewPanelNoDeps,
            `${THREAD}:beds/south.ts`,
            FilePreviewEvents.Opened({
              target: {
                path: "beds/north.ts",
                line: Option.none(),
                column: Option.none(),
              },
            })
          )
          .expect(tabs)
          .toHaveCount(2)
          .expect(tab("north.ts"))
          .toHaveAttribute("aria-selected", "true")
          .expect(tab("south.ts"))
          .toBeAbsent();
      })
  );

  it.effect(
    "tells two open files with the same name apart by their folders",
    () =>
      Effect.gen(function* () {
        const s = yield* withWork;

        s.subscription(REQUESTS, opened(fileAt("src/index.ts")))
          .emitted(changed("none"))
          .subscription(REQUESTS, opened(fileAt("test/index.ts")))
          .expect(tab("index.ts in src"))
          .toHaveAttribute("aria-selected", "false")
          .expect(tab("index.ts in test"))
          .toHaveAttribute("aria-selected", "true")
          .click(button("Close index.ts in test"))
          .expect(tab("index.ts"))
          .toHaveAttribute("aria-selected", "true")
          .expect(button("Close index.ts"))
          .toExist();
      })
  );

  it.effect(
    `remembers the last ${String(CLOSED_TABS_KEPT)} closed tabs and no more`,
    () =>
      Effect.gen(function* () {
        const paths = Array.from(
          { length: CLOSED_TABS_KEPT + 1 },
          (_, index) => `beds/bed-${String(index)}.ts`
        );
        const s = yield* withWork;

        s.subscription(REQUESTS, opened(fileAt(paths[0] ?? ""))).emitted(
          changed("none")
        );

        for (const path of paths.slice(1)) {
          s.subscription(REQUESTS, opened(fileAt(path)));
        }

        s.click(button("Close Work"));
        for (const [index] of paths.entries()) {
          s.click(button(`Close bed-${String(index)}.ts`));
        }

        s.expectMount(SurfaceFocus()).fireDocument("keydown", reopenKey);

        for (const _ of paths.slice(2)) {
          s.fireDocument("keydown", reopenKey).expectDefaultPrevented();
        }

        s.expect(tabs)
          .toHaveCount(CLOSED_TABS_KEPT)
          .fireDocument("keydown", reopenKey)
          .expectIgnored()
          .expect(tabs)
          .toHaveCount(CLOSED_TABS_KEPT)
          .expect(tab("bed-0.ts"))
          .toBeAbsent()
          .expect(tab("Work"))
          .toBeAbsent();
      })
  );
});

describe("the side panel's size", () => {
  it.effect("saves the width a drag of its edge leaves", () =>
    Effect.gen(function* () {
      const s = yield* withWork;

      s.mounted(PanelResize(), 612).expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { panelWidth: 612 },
      });

      s.resolve(SaveClientSettings, {
        ...DEFAULT_SETTINGS,
        panelWidth: 612,
      });
    })
  );

  it.effect("keeps a saved width and puts it on the page", () =>
    Effect.gen(function* () {
      const settings = yield* ClientSettings;
      const saved = yield* settings.update({ panelWidth: 612 });
      const root = document.createElement("html");

      applyClientSettings(root, saved);

      assert.strictEqual((yield* settings.get).panelWidth, 612);
      assert.strictEqual(
        root.style.getPropertyValue("--side-panel-width"),
        "612px"
      );
    }).pipe(Effect.provide(ClientSettings.layerTest))
  );

  it.effect("says so when this browser cannot save the width a drag left", () =>
    Effect.gen(function* () {
      const s = yield* withWork;

      s.mounted(PanelResize(), 612)
        .fail(SaveClientSettings, new SettingsNotSaved({ reason: "storage" }))
        .emitted(
          SidePanelEvents.Failed({
            reason: "This browser could not save the side panel's width.",
          })
        );
    })
  );

  it.effect(
    "follows a drag of its edge within bounds and hands over the width once it is let go",
    () =>
      Effect.gen(function* () {
        const thread = document.createElement("div");
        const aside = document.createElement("aside");
        const handle = document.createElement("div");
        thread.dataset.slot = "thread-view";
        aside.dataset.slot = "thread-panel";
        aside.append(handle);
        thread.append(aside);
        document.body.append(thread);
        Object.defineProperty(thread, "clientWidth", { value: 1400 });
        aside.getBoundingClientRect = () => new DOMRect(920, 0, 480, 800);

        const pointer = (name: string, clientX: number) =>
          handle.dispatchEvent(
            new PointerEvent(name, {
              bubbles: true,
              cancelable: true,
              button: 0,
              pointerId: 1,
              clientX,
            })
          );
        const seen = yield* Stream.runCollect(
          panelResizes(handle).pipe(Stream.take(3))
        ).pipe(Effect.forkChild);

        yield* Effect.yieldNow;
        pointer("pointerdown", 1000);
        pointer("pointerup", 1000);
        pointer("pointerdown", 1000);
        pointer("pointermove", 900);
        const followed = aside.style.getPropertyValue("--side-panel-width");
        pointer("pointerup", 900);
        pointer("lostpointercapture", 900);
        pointer("pointerdown", 1000);
        pointer("pointermove", 200);
        pointer("pointerup", 200);
        handle.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })
        );

        const widths = yield* Fiber.join(seen);
        thread.remove();

        assert.strictEqual(followed, "580px");
        assert.deepStrictEqual(widths, [
          580,
          1400 - MIN_TRANSCRIPT_WIDTH,
          480 + 32,
        ]);
        assert.strictEqual(
          aside.style.getPropertyValue("--side-panel-width"),
          "512px"
        );
      })
  );

  it("leaves the transcript its room and never shrinks below the least width", () => {
    assert.strictEqual(clampedWidth(900, 1200), 1200 - MIN_TRANSCRIPT_WIDTH);
    assert.strictEqual(clampedWidth(500, 1200), 500);
    assert.strictEqual(clampedWidth(100, 1200), MIN_PANEL_WIDTH);
    assert.strictEqual(clampedWidth(500, 400), MIN_PANEL_WIDTH);
  });

  it.effect(
    "leaves maximised when its last tab closes so the transcript comes back",
    () =>
      Effect.gen(function* () {
        const s = yield* withWork;

        s.click(button("Maximise side panel"))
          .emitted(changed("work", true))
          .click(button("Close Work"))
          .emitted(changed("none", false))
          .expectMount(PanelResize())
          .expectMount(SurfaceFocus())
          .expect(panel)
          .toHaveAttribute("data-panel", "launcher");
      })
  );

  it.effect("maximises to the whole thread and restores", () =>
    Effect.gen(function* () {
      const s = yield* withWork;

      s.click(button("Maximise side panel"))
        .emitted(changed("work", true))
        .expect(panel)
        .toHaveAttribute("data-maximised", "true")
        .expect(Locator.attr("data-slot", "side-panel-resize"))
        .toBeAbsent()
        .click(button("Restore side panel"))
        .emitted(changed("work"))
        .expectMount(PanelResize())
        .expect(panel)
        .toHaveAttribute("data-maximised", "false");
    })
  );
});

const ChannelProbeMessage = UiSchema.TaggedEnum({
  ClickedOpen: { threadId: ThreadId, path: Schema.String },
  Heard: { tab: Schema.String },
});

const ChannelProbe = Html.component({
  name: "PanelChannelProbe",
  props: Schema.Struct({}),
  model: Schema.Struct({ heard: Schema.Array(Schema.String) }),
  message: ChannelProbeMessage,
}).make({
  init: () => ({ heard: [] }),
  update: {
    ClickedOpen: ($, { path, threadId }) =>
      $.run(
        RequestPanel.make({
          threadId,
          request: PanelRequest.Open({ tab: fileAt(path) }),
        })
      ),
    Heard: ($, { tab: heard }) => ({ heard: [...$.model.heard, heard] }),
  },
  subscriptions: () => [
    Subscription.make(
      "probe",
      panelRequests(THREAD).stream.pipe(
        Stream.filter(SidePanelMessage.is("GotRequest")),
        Stream.map(({ request }) =>
          ChannelProbeMessage.Heard({
            tab: PanelRequest.is("ToggleVisibility")(request)
              ? "toggle"
              : tabKeyOf(request.tab),
          })
        )
      )
    ),
  ],
  view: (h, model) =>
    h.div.children(
      h.button
        .on(
          "click",
          ChannelProbeMessage.ClickedOpen({
            threadId: THREAD,
            path: "beds/south.ts",
          })
        )
        .children("Open south.ts here"),
      h.button
        .on(
          "click",
          ChannelProbeMessage.ClickedOpen({
            threadId: ThreadId.make("thread-elsewhere"),
            path: "beds/north.ts",
          })
        )
        .children("Open north.ts elsewhere"),
      h.p.attr("data-slot", "heard").children(model.heard.join(" "))
    ),
});

describe("the side panel's requests", () => {
  it.effect(
    "carries a RequestPanel from anywhere to the panel of the thread it names",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChannelProbe, {});
          const heard = Locator.attr("data-slot", "heard");

          yield* play.click(button("Open north.ts elsewhere"));
          yield* play.click(button("Open south.ts here"));
          yield* play.expect(heard).toHaveText("file:beds/south.ts");
        })
      ).pipe(
        Effect.provide(
          RequestPanel.layer.pipe(
            Layer.provideMerge(PanelRequests.layer),
            Layer.provideMerge(TestHost.layer())
          )
        )
      )
  );

  it.effect("delivers a request only to the thread it names", () =>
    Effect.gen(function* () {
      const requests = yield* PanelRequests;
      const heard = yield* requests
        .requests(THREAD)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

      yield* Effect.yieldNow;
      yield* requests.publish(
        ThreadId.make("thread-elsewhere"),
        PanelRequest.Open({ tab: PanelTab.Goal() })
      );
      yield* requests.publish(
        THREAD,
        PanelRequest.Open({ tab: fileAt("beds/south.ts") })
      );

      assert.deepStrictEqual(yield* Fiber.join(heard), [
        PanelRequest.Open({ tab: fileAt("beds/south.ts") }),
      ]);
    }).pipe(Effect.provide(PanelRequests.layer))
  );
});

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

const SIDEBAR = viewOf(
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
    ],
    threads: [],
    requests: [],
    goals: [],
    visits: [],
  })
);

const heading = (name: string) => HtmlLocator.role("heading", { name });

const decodePanelSeen = Schema.decodeUnknownSync(
  Schema.Struct({ keys: PanelKeys, escapeHeld: Schema.Boolean })
);

const panelSeen = (view: Scene.Steps.Any["view"]) =>
  decodePanelSeen(Scene.children(view, SidePanelNoDeps)[0]?.props);

describe("the thread around its side panel", () => {
  it.effect("hides the transcript column while the panel is maximised", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);
      const main = HtmlLocator.role("region", { name: "Thread" });

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
        )
        .expect(main)
        .toHaveAttribute("class", /^(?!.*lg:hidden)/u)
        .childEmit(SidePanelNoDeps, THREAD, changed("work", true))
        .emitted(ThreadViewEvents.ToggledPanel({ panel: "work" }))
        .expect(main)
        .toHaveAttribute("class", /lg:hidden/u);
    })
  );

  it.effect(
    "gives its side panel the keyboard the thread has and holds Escape while renaming",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, {
          ...threadProps,
          overlayActive: true,
        });

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded(
            "transcript",
            emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
          );

        assert.deepStrictEqual(panelSeen(s.view), {
          keys: "off",
          escapeHeld: false,
        });

        s.props({ ...threadProps, keyboardScope: "overlay" });

        assert.deepStrictEqual(panelSeen(s.view), {
          keys: "overlay",
          escapeHeld: false,
        });

        s.props(threadProps)
          .fire(heading("Garden planner"), "dblclick")
          .expectMount(
            Locator.attr("data-slot", "rename-form"),
            Dismissal.TrackDismissal({ reasons: ["escape-key"] })
          )
          .expectMount(FocusInput({ focusToken: 0 }));

        assert.deepStrictEqual(panelSeen(s.view), {
          keys: "page",
          escapeHeld: true,
        });
      })
  );

  it.effect("shows the side panel's failures in the thread's alert", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
        )
        .childEmit(
          SidePanelNoDeps,
          THREAD,
          SidePanelEvents.Failed({
            reason: "This browser could not save the side panel's width.",
          })
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("This browser could not save the side panel's width.");
    })
  );

  it.effect("names a project thread without a title by its project", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, {
        ...threadProps,
        isProjectThread: true,
      });

      s.loaded("detail", detailOf(threadRecord({ title: Option.none() })))
        .loaded("goal", NO_GOAL)
        .loaded("sidebar", SIDEBAR)
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
        )
        .expect(heading("Garden"))
        .toExist()
        .expect(heading("Untitled thread"))
        .toBeAbsent();
    })
  );

  it.effect(
    "closes the title field as soon as a rename is sent and says when the brain refuses it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);
        const field = HtmlLocator.role("textbox", { name: "Thread title" });

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded(
            "transcript",
            emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
          )
          .fire(heading("Garden planner"), "dblclick")
          .expectMount(
            Locator.attr("data-slot", "rename-form"),
            Dismissal.TrackDismissal({ reasons: ["escape-key"] })
          )
          .expectMount(FocusInput({ focusToken: 0 }))
          .type(field, "Seed trays")
          .submit(Locator.attr("data-slot", "rename-form"))
          .expectExact(CairnUi.RenameThread)
          .expect(field)
          .toBeAbsent()
          .expect(heading("Garden planner"))
          .toExist();

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, title: "Seed trays" },
        });

        s.fail(CairnUi.RenameThread, NOT_ANSWERED)
          .expect(field)
          .toBeAbsent()
          .expect(HtmlLocator.role("alert"))
          .toHaveText("The brain did not answer. Try again.");
      })
  );
});
