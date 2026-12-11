import { ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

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
  PanelRequests,
  PanelTab,
} from "../src/features/thread/PanelRequests.ts";
import {
  clampedWidth,
  MIN_TRANSCRIPT_WIDTH,
  PanelResize,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import type { SidePanelProps } from "../src/features/thread/SidePanel.ts";
import { FocusInput } from "../src/features/thread/ThreadFindBar.ts";
import {
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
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
  keys: "page",
  escapeHeld: false,
};

const fileAt = (path: string, line: Option.Option<number> = Option.none()) =>
  PanelTab.File({ target: { path, line, column: Option.none() } });

const opened = (tab: PanelTab) =>
  SidePanelMessage.GotRequest({ request: PanelRequest.Open({ tab }) });

const tab = (name: string) => HtmlLocator.role("tab", { name });

const tabs = HtmlLocator.role("tab");

const button = (name: string) => HtmlLocator.role("button", { name });

const panel = Locator.attr("data-slot", "thread-panel");

const changed = (panelShown: "none" | "work" | "goal", maximised = false) =>
  SidePanelEvents.Changed({ panel: panelShown, maximised });

const reopenKey = {
  key: "T",
  code: "KeyT",
  ctrl: true,
  shift: true,
} as const;

const withWork = Effect.gen(function* () {
  const s = yield* HtmlScene.make(SidePanelNoDeps, panelProps);

  return s.expectMount(PanelResize());
});

const withWorkAndFile = Effect.gen(function* () {
  const s = yield* withWork;

  return s
    .subscription(REQUESTS, opened(fileAt("beds/south.ts")))
    .emitted(changed("none"));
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
          .expect(panel)
          .toBeAbsent()
          .fireDocument("keydown", reopenKey)
          .emitted(changed("work"))
          .expectMount(PanelResize())
          .expect(tab("Work"))
          .toExist()
          .fireDocument("keydown", reopenKey)
          .emitted(changed("none"))
          .expect(tabs)
          .toHaveCount(2);
      })
  );

  it.effect(
    "closes every tab at once and brings back the active one first",
    () =>
      Effect.gen(function* () {
        const s = yield* withWorkAndFile;

        s.click(button("Close side panel"))
          .expect(panel)
          .toBeAbsent()
          .fireDocument("keydown", reopenKey)
          .expectMount(PanelResize())
          .expect(tab("south.ts"))
          .toHaveAttribute("aria-selected", "true")
          .expect(tabs)
          .toHaveCount(1);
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
        .emitted(changed("none"))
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

  it.effect("follows a file to another path and closes when it asks", () =>
    Effect.gen(function* () {
      const s = yield* withWorkAndFile;

      s.childEmit(
        FilePreviewPanelNoDeps,
        `${THREAD}:beds/south.ts`,
        FilePreviewEvents.Opened({
          target: { path: "beds", line: Option.none(), column: Option.none() },
        })
      )
        .expect(tab("beds"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tabs)
        .toHaveCount(2)
        .childEmit(
          FilePreviewPanelNoDeps,
          `${THREAD}:beds`,
          FilePreviewEvents.Closed()
        )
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
          .fireDocument("keydown", { key: "w", code: "KeyW", ctrl: true })
          .expectIgnored()
          .expect(tab("Work"))
          .toExist();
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

  it("leaves the transcript its room and never shrinks below the least width", () => {
    assert.strictEqual(clampedWidth(900, 1200), 1200 - MIN_TRANSCRIPT_WIDTH);
    assert.strictEqual(clampedWidth(500, 1200), 500);
    assert.strictEqual(clampedWidth(100, 1200), MIN_PANEL_WIDTH);
    assert.strictEqual(clampedWidth(500, 400), MIN_PANEL_WIDTH);
  });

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

describe("the side panel's requests", () => {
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
  })
);

const heading = (name: string) => HtmlLocator.role("heading", { name });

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
