import { ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal, Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import {
  focusRegionStep,
  FocusRegion,
} from "../src/features/shell/FocusRegions.ts";
import {
  ProjectThreadsEvents,
  ProjectThreadsNoDeps,
} from "../src/features/shell/ProjectThreads.ts";
import {
  ArchiveUndoEvents,
  ArchiveUndoNoDeps,
  RowAction,
  rowActionsOf,
  rowTriggerId,
  threadLinkFrom,
} from "../src/features/shell/RowActions.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import { pressedKey } from "../src/features/shell/ThreadKeys.ts";
import { FocusInput } from "../src/features/thread/ThreadFindBar.ts";
import { ToastTimeout } from "../src/kit/Toast.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { CopyText } from "../src/queries/ClientCommands.ts";
import {
  AT,
  BRAIN_A,
  NOT_ANSWERED,
  PROJECT,
  RECEIPT,
  viewOf,
  machinesView,
} from "./Fixtures.ts";

const GARDEN = ThreadId.make("thread-garden");

const SEEDLINGS = ThreadId.make("thread-seedlings");

const BEDS = ThreadId.make("thread-beds");

const NODE = ThreadId.make("thread-node");

const IDLE_RUN: ThreadRow["run"] = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.some(AT),
  endedAt: Option.some(AT),
};

const WORKING_RUN: ThreadRow["run"] = {
  ...IDLE_RUN,
  activity: "working",
  endedAt: Option.none(),
};

const rowOf = (
  threadId: ThreadId,
  title: string,
  fields: Partial<ThreadRow> = {}
): ThreadRow => ({
  threadId,
  title: Option.some(title),
  model: Option.none(),
  relation: Option.none(),
  run: IDLE_RUN,
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  resting: false,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  ...fields,
});

const garden = rowOf(GARDEN, "Garden");

const seedlings = rowOf(SEEDLINGS, "Seedlings", {
  relation: Option.some("subagent"),
  branch: Option.some("cairn/seedlings"),
});

const beds = rowOf(BEDS, "Beds", {
  relation: Option.some("subagent"),
  run: WORKING_RUN,
});

const node = rowOf(NODE, "Bed layout", {
  relation: Option.some("workflow_node"),
});

const gardenRow: ProjectRow = {
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.some(garden),
  managed: [beds, seedlings, node],
  topLevel: [],
  liveCount: 1,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
};

const props = {
  brainId: BRAIN_A,
  row: gardenRow,
  activeThreadId: Option.none<ThreadId>(),
};

const rowFor = (threadId: ThreadId) =>
  Locator.and(
    Locator.attr("data-slot", "thread-row"),
    Locator.attr("data-thread", threadId)
  );

const item = (value: string) => Locator.attr("data-menu-item", value);

const button = (name: string) => HtmlLocator.role("button", { name });

const openMenuOn = (threadId: ThreadId) =>
  MenuEvents.RequestedOpen({
    reason: "trigger-press",
    triggerId: rowTriggerId(threadId),
  });

const picked = (value: string) => MenuEvents.Picked({ value });

const valuesOf = (row: ThreadRow, isProjectThread: boolean) =>
  rowActionsOf(row, { isProjectThread }).map((action) =>
    action.isDisabled ? `${action.value} (disabled)` : action.value
  );

const commandArgs = (s: {
  readonly pending: ReadonlyArray<{
    readonly command: { readonly args: unknown };
  }>;
}) => s.pending.map((run) => run.command.args);

describe("a thread row's menu", () => {
  it("offers each row what it can take, and never archive on the project thread", () => {
    assert.deepStrictEqual(valuesOf(garden, true), [
      RowAction.markUnread,
      RowAction.copyId,
      RowAction.copyLink,
    ]);
    assert.deepStrictEqual(
      valuesOf(rowOf(GARDEN, "Garden", { unseen: true }), true),
      [RowAction.copyId, RowAction.copyLink]
    );
    assert.deepStrictEqual(
      valuesOf(rowOf(GARDEN, "Garden", { run: WORKING_RUN }), true),
      [RowAction.copyId, RowAction.copyLink]
    );
    assert.deepStrictEqual(valuesOf(seedlings, false), [
      RowAction.rename,
      RowAction.regenerateTitle,
      RowAction.copyId,
      RowAction.copyLink,
      RowAction.copyBranch,
      RowAction.archive,
      RowAction.delete,
    ]);
    assert.deepStrictEqual(valuesOf(beds, false), [
      RowAction.rename,
      RowAction.regenerateTitle,
      RowAction.copyId,
      RowAction.copyLink,
      `${RowAction.archive} (disabled)`,
      RowAction.delete,
    ]);
    assert.deepStrictEqual(valuesOf(node, false), [
      RowAction.rename,
      RowAction.regenerateTitle,
      RowAction.copyId,
      RowAction.copyLink,
    ]);
  });

  it.effect(
    "opens on the row a right click or Shift+F10 named, with that row's actions",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

        s.loaded("machines", machinesView());

        s.expect(item(RowAction.copyId))
          .toBeAbsent()
          .childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
          .expect(item(RowAction.archive))
          .toExist()
          .expect(item(RowAction.delete))
          .toExist()
          .childEmit(KitMenu, "row-menu", openMenuOn(GARDEN))
          .expect(item(RowAction.copyId))
          .toExist()
          .expect(item(RowAction.archive))
          .toBeAbsent()
          .expect(item(RowAction.delete))
          .toBeAbsent();
      })
  );

  it.effect("makes every row the menu's area, under its own id", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.expect(Locator.attr("id", rowTriggerId(GARDEN)))
        .toHaveAttribute("data-menu-context")
        .expect(Locator.attr("id", rowTriggerId(SEEDLINGS)))
        .toHaveAttribute("data-menu-context");
    })
  );

  it.effect(
    "archives a subagent after asking once, then reports it for the Undo",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

        s.loaded("machines", machinesView());
        const confirm = HtmlLocator.role("group", {
          name: "Archive this thread?",
        });

        s.childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
          .childEmit(KitMenu, "row-menu", picked(RowAction.archive))
          .expect(confirm)
          .toHaveText(/Archive this subagent\?/u)
          .click(button("Cancel"))
          .expect(confirm)
          .toBeAbsent();

        assert.deepStrictEqual(s.pending, []);

        s.childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
          .childEmit(KitMenu, "row-menu", picked(RowAction.archive))
          .click(button("Archive"))
          .expectExact(CairnUi.ArchiveProjectThread);

        assert.deepStrictEqual(commandArgs(s), [
          { input: { projectId: PROJECT, threadId: SEEDLINGS } },
        ]);

        s.resolve(CairnUi.ArchiveProjectThread, RECEIPT)
          .emitted(
            ProjectThreadsEvents.Archived({
              projectId: PROJECT,
              threadId: SEEDLINGS,
              title: "Seedlings",
            })
          )
          .expect(confirm)
          .toBeAbsent();
      })
  );

  it.effect("asks nothing for a working subagent's Archive", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.childEmit(KitMenu, "row-menu", openMenuOn(BEDS))
        .expect(item(RowAction.archive))
        .toHaveAttribute("aria-disabled", "true")
        .childEmit(KitMenu, "row-menu", picked(RowAction.archive))
        .expect(HtmlLocator.role("group", { name: "Archive this thread?" }))
        .toBeAbsent();
    })
  );

  it.effect(
    "deletes a subagent after asking, and opens the project thread when it was open",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          brainId: BRAIN_A,
          row: gardenRow,
          activeThreadId: Option.some(SEEDLINGS),
        });

        s.loaded("machines", machinesView());

        s.childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
          .childEmit(KitMenu, "row-menu", picked(RowAction.delete))
          .expect(HtmlLocator.role("group", { name: "Delete this thread?" }))
          .toHaveText(/This cannot be undone\./u)
          .click(button("Delete"))
          .expectExact(CairnUi.DeleteThread);

        assert.deepStrictEqual(commandArgs(s), [
          { input: { projectId: PROJECT, threadId: SEEDLINGS } },
        ]);

        s.resolve(CairnUi.DeleteThread, RECEIPT).emitted(
          ProjectThreadsEvents.OpenedThread({ threadId: GARDEN })
        );
      })
  );

  it.effect("marks a settled project thread unread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.childEmit(KitMenu, "row-menu", openMenuOn(GARDEN))
        .childEmit(KitMenu, "row-menu", picked(RowAction.markUnread))
        .expectExact(CairnUi.MarkThreadUnread);

      assert.deepStrictEqual(commandArgs(s), [{ input: { threadId: GARDEN } }]);

      s.fail(CairnUi.MarkThreadUnread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
    })
  );

  it.effect("copies a row's thread ID and branch", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
        .childEmit(KitMenu, "row-menu", picked(RowAction.copyId))
        .expectExact(CopyText);

      assert.deepStrictEqual(commandArgs(s), [{ text: SEEDLINGS }]);

      s.resolve(CopyText, true)
        .childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
        .childEmit(KitMenu, "row-menu", picked(RowAction.copyBranch))
        .expectExact(CopyText);

      assert.deepStrictEqual(commandArgs(s), [{ text: "cairn/seedlings" }]);

      s.resolve(CopyText, true);
    })
  );

  it("builds a row's link from the page's brain", () => {
    assert.deepStrictEqual(
      [
        threadLinkFrom(
          `https://cairn.test/b/${BRAIN_A}/t/thread-other`,
          SEEDLINGS
        ),
        threadLinkFrom("https://cairn.test/onboarding", SEEDLINGS),
      ],
      [
        Option.some(`https://cairn.test/b/${BRAIN_A}/t/${SEEDLINGS}`),
        Option.none(),
      ]
    );
  });
});

const renameDismissal = Dismissal.TrackDismissal({ reasons: ["escape-key"] });

const renameFocus = FocusInput({ focusToken: 0 });

describe("renaming a row", () => {
  it.effect("starts on F2 and sends RenameThread on Enter", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());
      const field = HtmlLocator.role("textbox", { name: "Thread title" });

      s.keydown(rowFor(GARDEN), "F2")
        .expectIgnored()
        .expect(field)
        .toBeAbsent()
        .keydown(rowFor(SEEDLINGS), "F2")
        .expectMount(renameDismissal)
        .expectMount(renameFocus)
        .expect(field)
        .toHaveValue("Seedlings")
        .type(field, "Seed trays")
        .submit(field)
        .expectExact(CairnUi.RenameThread, HtmlCommand.Focus);

      assert.deepStrictEqual(commandArgs(s)[0], {
        input: { threadId: SEEDLINGS, title: "Seed trays" },
      });

      s.expect(field)
        .toBeAbsent()
        .expect(rowFor(SEEDLINGS))
        .toHaveAttribute("tabindex", "0")
        .resolve(CairnUi.RenameThread, RECEIPT)
        .resolve(HtmlCommand.Focus, { found: true });
    })
  );

  it.effect("starts from the menu and refuses an empty title", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());
      const field = HtmlLocator.role("textbox", { name: "Thread title" });

      s.childEmit(KitMenu, "row-menu", openMenuOn(SEEDLINGS))
        .childEmit(KitMenu, "row-menu", picked(RowAction.rename))
        .expectMount(renameDismissal)
        .expectMount(renameFocus)
        .type(field, "   ")
        .submit(field)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("A title needs 1 to 200 characters.");

      assert.deepStrictEqual(s.pending, []);
    })
  );
});

describe("moving through the rows with the keyboard", () => {
  it.effect(
    "keeps one tab stop, moves it with the arrows, Home and End, and opens the row it reaches",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

        s.loaded("machines", machinesView());

        s.expect(rowFor(GARDEN))
          .toHaveAttribute("tabindex", "0")
          .expect(rowFor(BEDS))
          .toHaveAttribute("tabindex", "-1")
          .keydown(rowFor(GARDEN), "ArrowDown")
          .expectExact(HtmlCommand.Focus)
          .expect(rowFor(BEDS))
          .toHaveAttribute("tabindex", "0")
          .expect(rowFor(GARDEN))
          .toHaveAttribute("tabindex", "-1")
          .resolve(HtmlCommand.Focus, { found: true })
          .keydown(rowFor(BEDS), "End")
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(rowFor(NODE))
          .toHaveAttribute("tabindex", "0")
          .keydown(rowFor(NODE), "ArrowDown")
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(rowFor(NODE))
          .toHaveAttribute("tabindex", "0")
          .keydown(rowFor(NODE), "ArrowUp")
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(rowFor(SEEDLINGS))
          .toHaveAttribute("tabindex", "0")
          .keydown(rowFor(SEEDLINGS), "Home")
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(rowFor(GARDEN))
          .toHaveAttribute("tabindex", "0")
          .click(rowFor(GARDEN))
          .emitted(ProjectThreadsEvents.OpenedThread({ threadId: GARDEN }));
      })
  );

  it.effect("starts the tab stop on the open thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row: gardenRow,
        activeThreadId: Option.some(SEEDLINGS),
      });

      s.loaded("machines", machinesView());

      s.expect(rowFor(SEEDLINGS))
        .toHaveAttribute("tabindex", "0")
        .expect(rowFor(GARDEN))
        .toHaveAttribute("tabindex", "-1");
    })
  );
});

describe("the archive's Undo", () => {
  const archived = {
    projectId: PROJECT,
    threadId: SEEDLINGS,
    title: "Seedlings",
  };

  it.effect("sends UnarchiveProjectThread and closes once it lands", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveUndoNoDeps, archived);

      s.expectExact(ToastTimeout)
        .expect(Locator.attr("data-slot", "toast"))
        .toHaveText(/Archived Seedlings/u)
        .click(button("Undo"))
        .expectExact(ToastTimeout, CairnUi.UnarchiveProjectThread);

      assert.deepStrictEqual(commandArgs(s)[1], {
        input: { projectId: PROJECT, threadId: SEEDLINGS },
      });

      s.resolve(CairnUi.UnarchiveProjectThread, RECEIPT).emitted(
        ArchiveUndoEvents.Closed()
      );
    })
  );

  it.effect("closes after its five seconds, or on Dismiss", () =>
    Effect.gen(function* () {
      const timed = yield* HtmlScene.make(ArchiveUndoNoDeps, archived);

      assert.deepStrictEqual(commandArgs(timed), [{ timeoutMs: 5000 }]);

      timed
        .resolve(ToastTimeout, undefined)
        .emitted(ArchiveUndoEvents.Closed());

      const dismissed = yield* HtmlScene.make(ArchiveUndoNoDeps, archived);

      dismissed.click(button("Dismiss")).emitted(ArchiveUndoEvents.Closed());
    })
  );

  it.effect("stays to say why when the Undo is refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveUndoNoDeps, archived);

      s.click(button("Undo"))
        .fail(CairnUi.UnarchiveProjectThread, NOT_ANSWERED)
        .resolve(ToastTimeout, undefined)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.")
        .expect(button("Undo"))
        .toExist();
    })
  );
});

describe("moving focus between areas", () => {
  it("binds F6 and Shift+F6 in the shell", () => {
    const f6 = {
      key: "F6",
      code: "F6",
      ctrl: false,
      meta: false,
      shift: false,
      alt: false,
      composing: false,
      repeat: false,
      editable: false,
      selectionStart: null,
      selectionEnd: null,
      defaultPrevented: false,
      timeStamp: 0,
      modal: false,
    };

    assert.deepStrictEqual(
      [
        pressedKey("shell", f6),
        pressedKey("shell", { ...f6, shift: true }),
        pressedKey("shell", { ...f6, modal: true }),
      ],
      [
        Option.some({ id: "next-region", index: 0 }),
        Option.some({ id: "previous-region", index: 0 }),
        Option.none(),
      ]
    );
  });

  it("cycles the thread list, the transcript, the composer and the side panel, skipping what is hidden", () => {
    document.body.innerHTML = `
      <aside data-slot="sidebar">
        <button data-slot="thread-row" tabindex="-1" id="first-row"></button>
        <button data-slot="thread-row" tabindex="0" id="stop-row"></button>
      </aside>
      <div aria-label="Transcript" id="transcript"></div>
      <form data-slot="composer"><textarea id="field"></textarea></form>
      <div data-slot="side-panel" style="display: none"><button id="hidden-panel"></button></div>
    `;

    const visited = [1, 1, 1, 1, -1].map((step) => {
      focusRegionStep(document, step);

      return document.activeElement?.id;
    });

    assert.deepStrictEqual(visited, [
      "stop-row",
      "transcript",
      "field",
      "stop-row",
      "field",
    ]);
    assert.strictEqual(
      document.querySelector("#transcript")?.getAttribute("tabindex"),
      "-1"
    );
  });
});

const SIDEBAR = shellSidebarOf({
  projects: [
    {
      projectId: PROJECT,
      title: "Garden",
      root: "/home/garden",
      isScratch: false,
      projectThreadId: Option.some(GARDEN),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: GARDEN,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some("Garden"),
      model: Option.none(),
      run: IDLE_RUN,
      requestedAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
});

const shellProps = {
  brainId: BRAIN_A,
  brains: [],
  route: Route.BrainHome({ brainId: BRAIN_A }),
  panel: "none",
  overlay: "none",
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
} as const;

const undoNotices = (view: Parameters<typeof Scene.children>[0]) =>
  Scene.children(view, ArchiveUndoNoDeps).map((child) => child.props);

describe("the shell's Undo notice", () => {
  it.effect(
    "shows the Undo for a row archived in the list until it closes",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);
        const archived = {
          projectId: PROJECT,
          threadId: SEEDLINGS,
          title: "Seedlings",
        };

        s.loaded("sidebar", viewOf(SIDEBAR));

        assert.deepStrictEqual(undoNotices(s.view), []);

        s.childEmit(
          ProjectThreadsNoDeps,
          PROJECT,
          ProjectThreadsEvents.Archived(archived)
        );

        assert.deepStrictEqual(undoNotices(s.view), [archived]);

        s.expect(
          Locator.and(
            Locator.attr("data-slot", "toast-region"),
            Locator.attr("role", "status")
          )
        ).toExist();

        s.childEmit(
          ArchiveUndoNoDeps,
          `archive-undo:${SEEDLINGS}`,
          ArchiveUndoEvents.Closed()
        );

        assert.deepStrictEqual(undoNotices(s.view), []);
      })
  );

  it.effect("moves focus to the next area on F6 and back on Shift+F6", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);
      const f6 = {
        key: "F6",
        code: "F6",
        ctrl: false,
        meta: false,
        shift: false,
        alt: false,
        composing: false,
        repeat: false,
        editable: false,
        selectionStart: null,
        selectionEnd: null,
        defaultPrevented: false,
        timeStamp: 0,
        modal: false,
      };

      s.keepPending("sidebar")
        .fireDocument("keydown", f6)
        .expectExact(FocusRegion);

      assert.deepStrictEqual(commandArgs(s), [{ step: 1 }]);

      s.resolve(FocusRegion, Component.noop)
        .fireDocument("keydown", { ...f6, shift: true })
        .expectExact(FocusRegion);

      assert.deepStrictEqual(commandArgs(s), [{ step: -1 }]);

      s.resolve(FocusRegion, Component.noop);
    })
  );
});
