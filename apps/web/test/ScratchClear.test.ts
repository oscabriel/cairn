import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import type { RelationToParent } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ShellSidebar,
  SidebarProject,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import { DeletePreviousNoDeps } from "../src/features/shell/DeletePrevious.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import {
  DeleteConfirmEvents,
  DeleteConfirmNoDeps,
  canDeleteThread,
} from "../src/features/thread/ThreadDelete.ts";
import {
  HeaderAction,
  headerActions,
} from "../src/features/thread/ThreadHeader.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { MintId, NavigateTo } from "../src/queries/ClientCommands.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  AT,
  BRAIN_A,
  brainSettings,
  detailOf,
  NO_GOAL,
  NO_STEPS,
  NOT_ANSWERED,
  PROJECT,
  RECEIPT,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const SCRATCH_PROJECT = ProjectId.make("project-scratch");

const OLD_SCRATCH = ThreadId.make("thread-scratch-old");

const OLDER_SCRATCH = ThreadId.make("thread-scratch-older");

const NEW_SCRATCH = "thread-scratch-new";

const PARENT = ThreadId.make("thread-parent");

const CHILD = ThreadId.make("thread-child");

const EARLIER = ThreadId.make("thread-earlier");

const EARLIEST = ThreadId.make("thread-earliest");

const button = (name: string) => HtmlLocator.role("button", { name });

const IDLE_RUN: ThreadRecord["run"] = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

const WORKING_RUN: ThreadRecord["run"] = { ...IDLE_RUN, activity: "working" };

const scratchLine = (threadId: ThreadId): ThreadRow => ({
  threadId,
  title: Option.some(Title.make("Scratch")),
  model: Option.some(SONNET),
  relation: Option.none(),
  run: IDLE_RUN,
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  resting: true,
  pendingRequests: NonNegativeInt.make(0),
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
});

const rowOf = (
  projectId: ProjectId,
  isScratch: boolean,
  topLevel: ReadonlyArray<ThreadId>,
  earlier: ReadonlyArray<ThreadId> = []
): ProjectRow => ({
  projectId,
  title: isScratch ? "Scratch" : "Garden",
  isScratch,
  projectThread: Option.none(),
  managed: [],
  topLevel: topLevel.map(scratchLine),
  liveCount: 0,
  restingCount: 0,
  earlierCount: earlier.length,
  pendingRequests: 0,
  needsYou: false,
});

const sidebarOf = (
  rows: ReadonlyArray<readonly [ProjectRow, ReadonlyArray<ThreadId>]>
) =>
  viewOf<ShellSidebar>({
    projects: rows.map(([row, earlier]): SidebarProject => ({
      projectId: row.projectId,
      title: row.title,
      root: `/home/projects/${row.title.toLowerCase()}`,
      isScratch: row.isScratch,
      projectThreadId: Option.none(),
      earlierThreadIds: earlier,
    })),
    threads: [],
    requests: [],
    goals: [],
    visits: [],
    rows: rows.map(([row]) => row),
    needsYouCount: 0,
  });

const shellProps = {
  brainId: BRAIN_A,
  brains: [],
  route: Route.BrainHome({ brainId: BRAIN_A }),
  panel: "none" as const,
  overlay: "scratch" as const,
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
};

const deleteInputOf = (args: unknown): unknown =>
  Predicate.hasProperty(args, "input") ? args.input : undefined;

describe("clearing the scratch thread", () => {
  it.effect(
    "launches the new scratch thread, then deletes each older one in turn",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

        s.loaded(
          "sidebar",
          sidebarOf([
            [rowOf(SCRATCH_PROJECT, true, [OLD_SCRATCH, OLDER_SCRATCH]), []],
          ])
        )
          .loaded("settings", viewOf(brainSettings()))
          .click(button("Clear"))
          .resolve(MintId, NEW_SCRATCH)
          .expectExact(CairnUi.LaunchScratchThread)
          .resolve(CairnUi.LaunchScratchThread, RECEIPT)
          .expectExact(CairnUi.DeleteThread);

        const first = deleteInputOf(s.pending[0]?.command.args);

        s.resolve(CairnUi.DeleteThread, RECEIPT).expectExact(
          CairnUi.DeleteThread
        );

        const second = deleteInputOf(s.pending[0]?.command.args);

        s.resolve(CairnUi.DeleteThread, RECEIPT).expectNone();

        assert.deepStrictEqual(
          [first, second],
          [
            { projectId: SCRATCH_PROJECT, threadId: OLD_SCRATCH },
            { projectId: SCRATCH_PROJECT, threadId: OLDER_SCRATCH },
          ]
        );
      })
  );

  it.effect("deletes nothing when there was no scratch thread yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded("sidebar", sidebarOf([[rowOf(SCRATCH_PROJECT, true, []), []]]))
        .loaded("settings", viewOf(brainSettings()))
        .click(button("Start scratch thread"))
        .resolve(MintId, NEW_SCRATCH)
        .resolve(CairnUi.LaunchScratchThread, RECEIPT)
        .expectNone();
    })
  );

  it.effect("says why when the old scratch thread could not be deleted", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded(
        "sidebar",
        sidebarOf([[rowOf(SCRATCH_PROJECT, true, [OLD_SCRATCH]), []]])
      )
        .loaded("settings", viewOf(brainSettings()))
        .click(button("Clear"))
        .resolve(MintId, NEW_SCRATCH)
        .resolve(CairnUi.LaunchScratchThread, RECEIPT)
        .fail(CairnUi.DeleteThread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
    })
  );
});

const managedBy = (relation: RelationToParent) =>
  Option.some({ parentThreadId: PARENT, rootThreadId: PARENT, relation });

const subagent = (fields: Partial<ThreadRecord> = {}): ThreadRecord =>
  threadRecord({
    lineage: managedBy("subagent"),
    title: Option.some("Seed list"),
    ...fields,
  });

const openPanel = (children: ReadonlyArray<ThreadRecord>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(WorkPanelNoDeps, {
      brainId: BRAIN_A,
      threadId: PARENT,
    });

    return s.loaded("steps", NO_STEPS).loaded(
      "detail",
      detailOf(threadRecord(), {
        children: children.map((thread, index) => ({
          threadId: ThreadId.make(`${CHILD}-${String(index)}`),
          thread,
        })),
      })
    );
  });

describe("deleting a subagent from the work panel", () => {
  it.effect("deletes a resting subagent after asking", () =>
    Effect.gen(function* () {
      const s = yield* openPanel([subagent()]);
      const confirm = HtmlLocator.role("group", {
        name: "Delete Seed list?",
      });

      s.click(button("Delete Seed list"))
        .expect(confirm)
        .toExist()
        .expect(button("Archive Seed list"))
        .toBeAbsent()
        .click(button("Keep"))
        .expect(confirm)
        .toBeAbsent();

      assert.deepStrictEqual(s.pending, []);

      s.click(button("Delete Seed list"))
        .click(button("Delete now"))
        .expectExact(CairnUi.DeleteThread);

      assert.deepStrictEqual(deleteInputOf(s.pending[0]?.command.args), {
        projectId: PROJECT,
        threadId: ThreadId.make(`${CHILD}-0`),
      });

      s.resolve(CairnUi.DeleteThread, RECEIPT).expect(confirm).toBeAbsent();
    })
  );

  it.effect(
    "offers Delete on an archived subagent, and none on a working one or a workflow node",
    () =>
      Effect.gen(function* () {
        const s = yield* openPanel([
          subagent({ title: Option.some("Old list"), archived: true }),
          subagent({ title: Option.some("Busy list"), run: WORKING_RUN }),
          subagent({
            title: Option.some("Bed layout"),
            lineage: managedBy("workflow_node"),
          }),
        ]);

        s.expect(button("Delete Old list"))
          .toExist()
          .expect(button("Delete Busy list"))
          .toBeAbsent()
          .expect(button("Delete Bed layout"))
          .toBeAbsent();
      })
  );

  it.effect("wraps its confirm so it fits a phone-width panel", () =>
    Effect.gen(function* () {
      const s = yield* openPanel([subagent()]);

      s.click(button("Delete Seed list"))
        .expect(
          Locator.and(
            HtmlLocator.role("group", { name: "Delete Seed list?" }),
            Locator.attr("class", /flex-wrap/u)
          )
        )
        .toExist();
    })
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

const DELETE_KEY = `delete-${THREAD}`;

const deleteItem = Locator.attr("data-menu-item", HeaderAction.delete);

const openThread = (thread: ThreadRecord, isProjectThread = false) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, {
      ...threadProps,
      isProjectThread,
    });

    return s
      .loaded("detail", detailOf(thread))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded(
        "transcript",
        emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
      );
  });

const placedKeys = (node: Locator.Node): ReadonlyArray<string> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [node.key]
    : []),
  ...(node.children ?? []).flatMap(placedKeys),
];

const deleteOffered = (thread: ThreadRecord, isProjectThread = false) =>
  headerActions(
    "showAll",
    true,
    false,
    false,
    canDeleteThread(Option.some(thread), isProjectThread)
  )
    .map((action) => action.value)
    .includes(HeaderAction.delete);

describe("deleting a thread from its header", () => {
  it("offers Delete thread except on the project thread, a scratch thread or a workflow node", () => {
    assert.deepStrictEqual(
      [
        deleteOffered(subagent()),
        deleteOffered(threadRecord({ archived: true })),
        deleteOffered(threadRecord(), true),
        deleteOffered(
          threadRecord({
            workspace: { _tag: "ScratchDir", path: Option.none() },
          })
        ),
        deleteOffered(threadRecord({ lineage: managedBy("workflow_node") })),
      ],
      [true, true, false, false, false]
    );
  });

  it.effect("opens the confirm from the menu and closes it on Escape", () =>
    Effect.gen(function* () {
      const s = yield* openThread(subagent());

      s.expect(deleteItem).toExist();

      assert.notInclude(placedKeys(s.root), DELETE_KEY);

      s.childEmit(
        KitMenu,
        "thread-menu",
        MenuEvents.Picked({ value: HeaderAction.delete })
      );

      assert.include(placedKeys(s.root), DELETE_KEY);

      s.fireDocument("keydown", { key: "Escape" });

      assert.notInclude(placedKeys(s.root), DELETE_KEY);

      s.childEmit(
        KitMenu,
        "thread-menu",
        MenuEvents.Picked({ value: HeaderAction.delete })
      ).childEmit(
        DeleteConfirmNoDeps,
        DELETE_KEY,
        DeleteConfirmEvents.Closed()
      );

      assert.notInclude(placedKeys(s.root), DELETE_KEY);
    })
  );

  it.effect("opens no confirm on the project thread", () =>
    Effect.gen(function* () {
      const s = yield* openThread(threadRecord(), true);

      s.expect(deleteItem).toBeAbsent();
      s.childEmit(
        KitMenu,
        "thread-menu",
        MenuEvents.Picked({ value: HeaderAction.delete })
      );

      assert.notInclude(placedKeys(s.root), DELETE_KEY);
    })
  );
});

describe("the delete confirm", () => {
  const props = {
    brainId: BRAIN_A,
    projectId: PROJECT,
    threadId: CHILD,
    parentId: Option.some(PARENT),
    working: false,
  };

  const confirm = HtmlLocator.role("group", { name: "Delete this thread?" });

  it.effect("sends DeleteThread, then opens the parent thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeleteConfirmNoDeps, props);

      s.expect(confirm)
        .toHaveText(/^Delete this thread\? Its subagents are deleted with it/u)
        .click(button("Delete"))
        .expectExact(CairnUi.DeleteThread);

      assert.deepStrictEqual(deleteInputOf(s.pending[0]?.command.args), {
        projectId: PROJECT,
        threadId: CHILD,
      });

      s.resolve(CairnUi.DeleteThread, RECEIPT)
        .emitted(DeleteConfirmEvents.Closed())
        .expectExact(NavigateTo);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        path: formatRoute(
          Route.Thread({
            brainId: BRAIN_A,
            threadId: PARENT,
            approvalId: Option.none(),
          })
        ),
      });

      s.resolve(NavigateTo, Component.noop);
    })
  );

  it.effect("goes to the brain's home after deleting a top-level thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeleteConfirmNoDeps, {
        ...props,
        parentId: Option.none(),
        working: true,
      });

      s.expect(confirm)
        .toHaveText(/It is working, and deleting stops it\./u)
        .click(button("Delete"))
        .resolve(CairnUi.DeleteThread, RECEIPT)
        .emitted(DeleteConfirmEvents.Closed())
        .expectExact(NavigateTo);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        path: formatRoute(Route.BrainHome({ brainId: BRAIN_A })),
      });

      s.resolve(NavigateTo, Component.noop);
    })
  );

  it.effect("stays open and says why when the brain does not answer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeleteConfirmNoDeps, props);

      s.click(button("Delete"))
        .fail(CairnUi.DeleteThread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.")
        .expect(confirm)
        .toExist();
    })
  );
});

describe("deleting every previous thread of a project", () => {
  it.effect("asks, then deletes each earlier project thread in turn", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeletePreviousNoDeps, {
        projectId: PROJECT,
      });
      const ask = HtmlLocator.role("group", {
        name: "Delete all previous threads?",
      });

      s.loaded(
        "sidebar",
        sidebarOf([
          [rowOf(PROJECT, false, [], [EARLIER, EARLIEST]), [EARLIER, EARLIEST]],
        ])
      )
        .click(button("Delete all previous"))
        .expect(ask)
        .toHaveText(
          /Delete all 2 previous threads and their subagents\? This cannot be undone\./u
        )
        .click(button("Delete all"))
        .expectExact(CairnUi.DeleteThread);

      const first = deleteInputOf(s.pending[0]?.command.args);

      s.resolve(CairnUi.DeleteThread, RECEIPT).expectExact(
        CairnUi.DeleteThread
      );

      const second = deleteInputOf(s.pending[0]?.command.args);

      s.resolve(CairnUi.DeleteThread, RECEIPT)
        .expectNone()
        .expect(ask)
        .toBeAbsent();

      assert.deepStrictEqual(
        [first, second],
        [
          { projectId: PROJECT, threadId: EARLIER },
          { projectId: PROJECT, threadId: EARLIEST },
        ]
      );
    })
  );

  it.effect("shows nothing when the project has no previous thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeletePreviousNoDeps, {
        projectId: PROJECT,
      });

      s.loaded("sidebar", sidebarOf([[rowOf(PROJECT, false, []), []]]))
        .expect(button("Delete all previous"))
        .toBeAbsent();
    })
  );
});
