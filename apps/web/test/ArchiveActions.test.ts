import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { RelationToParent } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ShellSidebar,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { MakeProjectThreadNoDeps } from "../src/features/thread/MakeProjectThread.ts";
import { ReadOnlyBarNoDeps } from "../src/features/thread/ReadOnlyBar.ts";
import {
  ArchiveConfirmEvents,
  ArchiveConfirmNoDeps,
  canArchiveThread,
  HeaderAction,
  headerActions,
} from "../src/features/thread/ThreadHeader.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  AT,
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NO_STEPS,
  NOT_ANSWERED,
  PROJECT,
  RECEIPT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const PARENT = ThreadId.make("thread-parent");

const CHILD = ThreadId.make("thread-child");

const OTHER_PROJECT = ProjectId.make("project-orchard");

const managedBy = (relation: RelationToParent) =>
  Option.some({ parentThreadId: PARENT, rootThreadId: PARENT, relation });

const subagent = (fields: Partial<ThreadRecord> = {}): ThreadRecord =>
  threadRecord({ lineage: managedBy("subagent"), ...fields });

const WORKING_RUN: ThreadRecord["run"] = {
  activity: "working",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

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

const EMPTY_TRANSCRIPT = emptyTranscript({
  brainId: BRAIN_A,
  threadId: THREAD,
});

const ARCHIVE_KEY = `archive-${THREAD}`;

const button = (name: string) => HtmlLocator.role("button", { name });

const confirmGroup = HtmlLocator.role("group", {
  name: "Archive this thread?",
});

const readOnlyBar = Locator.attr("data-slot", "read-only-bar");

const openThread = (thread: ThreadRecord) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    return s
      .loaded("detail", detailOf(thread))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", EMPTY_TRANSCRIPT);
  });

const openBar = (thread: ThreadRecord) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ReadOnlyBarNoDeps, { threadId: THREAD });

    return s.loaded("detail", detailOf(thread));
  });

interface PlacedChild {
  readonly key: string;
  readonly props: Locator.Node["props"];
}

const placedChildren = (node: Locator.Node): ReadonlyArray<PlacedChild> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [{ key: node.key, props: node.props }]
    : []),
  ...(node.children ?? []).flatMap(placedChildren),
];

const placedChildKeys = (node: Locator.Node): ReadonlyArray<string> =>
  placedChildren(node).map((child) => child.key);

const archiveItem = Locator.attr("data-menu-item", HeaderAction.archive);

const pickedArchive = MenuEvents.Picked({ value: HeaderAction.archive });

const archiveOffered = (thread: ThreadRecord): boolean =>
  headerActions("showAll", true, canArchiveThread(Option.some(thread)))
    .map((action) => action.value)
    .includes(HeaderAction.archive);

describe("archiving a subagent from its header", () => {
  it("offers Archive thread only on a subagent that is not archived", () => {
    assert.deepStrictEqual(
      [
        archiveOffered(subagent()),
        archiveOffered(subagent({ run: WORKING_RUN })),
        archiveOffered(subagent({ archived: true })),
        archiveOffered(threadRecord()),
        archiveOffered(threadRecord({ lineage: managedBy("workflow_node") })),
        archiveOffered(threadRecord({ lineage: managedBy("judge") })),
      ],
      [true, true, false, false, false, false]
    );
  });

  it.effect("opens the confirm from the menu and drops it once it closes", () =>
    Effect.gen(function* () {
      const s = yield* openThread(subagent());

      assert.notInclude(placedChildKeys(s.root), ARCHIVE_KEY);

      s.childEmit(KitMenu, "thread-menu", pickedArchive);

      assert.include(placedChildKeys(s.root), ARCHIVE_KEY);

      s.childEmit(
        ArchiveConfirmNoDeps,
        ARCHIVE_KEY,
        ArchiveConfirmEvents.Closed()
      );

      assert.notInclude(placedChildKeys(s.root), ARCHIVE_KEY);
    })
  );

  it.effect("puts Archive thread in the header's menu only on a subagent", () =>
    Effect.gen(function* () {
      const offered = yield* openThread(subagent());

      offered.expect(archiveItem).toExist();

      const topLevel = yield* openThread(threadRecord());

      topLevel.expect(archiveItem).toBeAbsent();

      const archived = yield* openThread(subagent({ archived: true }));

      archived.expect(archiveItem).toBeAbsent();
    })
  );

  it.effect(
    "hands the confirm the thread's project and that it is working",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(
          subagent({ projectId: OTHER_PROJECT, run: WORKING_RUN })
        );

        s.expectMount(ObserveList({ id: `transcript-${THREAD}` })).childEmit(
          KitMenu,
          "thread-menu",
          pickedArchive
        );

        assert.deepStrictEqual(
          placedChildren(s.root).find((child) => child.key === ARCHIVE_KEY),
          {
            key: ARCHIVE_KEY,
            props: {
              projectId: OTHER_PROJECT,
              threadId: THREAD,
              working: true,
            },
          }
        );
      })
  );

  it.effect("closes the confirm on Escape", () =>
    Effect.gen(function* () {
      const s = yield* openThread(subagent());

      s.childEmit(KitMenu, "thread-menu", pickedArchive);

      assert.include(placedChildKeys(s.root), ARCHIVE_KEY);

      s.fireDocument("keydown", { key: "Escape" });

      assert.notInclude(placedChildKeys(s.root), ARCHIVE_KEY);
    })
  );

  it.effect("opens no confirm on a thread that is not a subagent", () =>
    Effect.gen(function* () {
      const s = yield* openThread(threadRecord());

      s.childEmit(KitMenu, "thread-menu", pickedArchive);

      assert.notInclude(placedChildKeys(s.root), ARCHIVE_KEY);
    })
  );
});

describe("the archive confirm", () => {
  const props = { projectId: PROJECT, threadId: CHILD, working: false };

  it.effect("sends ArchiveProjectThread with the thread's project", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveConfirmNoDeps, props);

      s.expect(confirmGroup)
        .toHaveText(
          /^Archive this subagent\? It becomes read only and leaves the sidebar\./u
        )
        .click(button("Archive"))
        .expectExact(CairnUi.ArchiveProjectThread);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { projectId: PROJECT, threadId: CHILD },
      });

      s.resolve(CairnUi.ArchiveProjectThread, RECEIPT).emitted(
        ArchiveConfirmEvents.Closed()
      );
    })
  );

  it.effect("says that archiving a working subagent stops it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveConfirmNoDeps, {
        ...props,
        working: true,
      });

      s.expect(confirmGroup).toHaveText(
        /It is working, and archiving stops it\./u
      );
    })
  );

  it.effect("closes on Cancel without sending anything", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveConfirmNoDeps, props);

      s.click(button("Cancel")).emitted(ArchiveConfirmEvents.Closed());

      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect("stays open and says why when the brain does not answer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ArchiveConfirmNoDeps, props);

      s.click(button("Archive"))
        .fail(CairnUi.ArchiveProjectThread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.")
        .expect(confirmGroup)
        .toExist();
    })
  );
});

describe("archiving a subagent from the work panel", () => {
  const restingChild = subagent({
    projectId: PROJECT,
    title: Option.some("Seed list"),
  });

  it.effect("archives a resting subagent after asking", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(threadRecord(), {
            children: [{ threadId: CHILD, thread: restingChild }],
          })
        )
        .click(button("Archive Seed list"))
        .expect(HtmlLocator.role("group", { name: "Archive Seed list?" }))
        .toExist()
        .click(button("Keep"))
        .expect(HtmlLocator.role("group", { name: "Archive Seed list?" }))
        .toBeAbsent();

      assert.deepStrictEqual(s.pending, []);

      s.click(button("Archive Seed list"))
        .click(button("Archive now"))
        .expectExact(CairnUi.ArchiveProjectThread);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { projectId: PROJECT, threadId: CHILD },
      });

      s.resolve(CairnUi.ArchiveProjectThread, RECEIPT)
        .loaded(
          "detail",
          detailOf(threadRecord(), {
            children: [
              { threadId: CHILD, thread: { ...restingChild, archived: true } },
            ],
          })
        )
        .expect(button("Archive Seed list"))
        .toBeAbsent()
        .expect(Locator.text("Archived"))
        .toExist();
    })
  );

  it.effect("offers no archive on a working subagent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(threadRecord(), {
            children: [
              {
                threadId: CHILD,
                thread: { ...restingChild, run: WORKING_RUN },
              },
            ],
          })
        )
        .expect(Locator.text("Seed list"))
        .toExist()
        .expect(button("Archive Seed list"))
        .toBeAbsent();
    })
  );

  it.effect("offers no archive on a resting workflow node or judge", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });
      const NODE = ThreadId.make("thread-node");
      const JUDGE = ThreadId.make("thread-judge");

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(threadRecord(), {
            children: [
              {
                threadId: NODE,
                thread: threadRecord({
                  lineage: managedBy("workflow_node"),
                  title: Option.some("Bed layout"),
                }),
              },
              {
                threadId: JUDGE,
                thread: threadRecord({
                  lineage: managedBy("judge"),
                  title: Option.some("Layout check"),
                }),
              },
            ],
          })
        )
        .expect(Locator.text("Bed layout"))
        .toExist()
        .expect(Locator.text("Layout check"))
        .toExist()
        .expect(button("Archive Bed layout"))
        .toBeAbsent()
        .expect(button("Archive Layout check"))
        .toBeAbsent();
    })
  );

  it.effect("keeps asking and says why when the archive fails", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });
      const asking = HtmlLocator.role("group", { name: "Archive Seed list?" });

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(threadRecord(), {
            children: [{ threadId: CHILD, thread: restingChild }],
          })
        )
        .click(button("Archive Seed list"))
        .click(button("Archive now"))
        .fail(CairnUi.ArchiveProjectThread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.")
        .expect(asking)
        .toExist();
    })
  );
});

const projectRow = (projectThread: Option.Option<ThreadId>): ProjectRow => ({
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.map(projectThread, (threadId) => ({
    threadId,
    title: Option.none(),
    model: Option.none(),
    relation: Option.none(),
    run: WORKING_RUN,
    resting: false,
    pendingRequests: 0,
    requestKinds: [],
    liveChildren: 0,
    unseen: false,
    goal: Option.none(),
    lastActivityAt: AT,
    branch: Option.none(),
    spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  })),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 1,
  pendingRequests: 0,
  needsYou: false,
});

const sidebarWith = (rows: ReadonlyArray<ProjectRow>) =>
  viewOf<ShellSidebar>({
    projects: [],
    threads: [],
    requests: [],
    goals: [],
    visits: [],
    rows,
    needsYouCount: 0,
  });

const makeButton = button("Make this the project thread");

describe("making an earlier project thread current again", () => {
  it.effect("is offered only while the project has no project thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MakeProjectThreadNoDeps, {
        projectId: PROJECT,
        threadId: THREAD,
      });

      s.loaded(
        "sidebar",
        sidebarWith([projectRow(Option.some(ThreadId.make("thread-fresh")))])
      )
        .expect(makeButton)
        .toBeAbsent()
        .loaded(
          "sidebar",
          sidebarWith([
            { ...projectRow(Option.none()), projectId: OTHER_PROJECT },
            projectRow(Option.some(ThreadId.make("thread-fresh"))),
          ])
        )
        .expect(makeButton)
        .toBeAbsent()
        .loaded(
          "sidebar",
          sidebarWith([{ ...projectRow(Option.none()), isScratch: true }])
        )
        .expect(makeButton)
        .toBeAbsent()
        .loaded("sidebar", sidebarWith([projectRow(Option.none())]))
        .click(makeButton)
        .expectExact(CairnUi.UnarchiveProjectThread);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { projectId: PROJECT, threadId: THREAD },
      });

      s.resolve(CairnUi.UnarchiveProjectThread, RECEIPT)
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    })
  );

  it.effect("says why when the brain refuses", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MakeProjectThreadNoDeps, {
        projectId: PROJECT,
        threadId: THREAD,
      });

      s.loaded("sidebar", sidebarWith([projectRow(Option.none())]))
        .click(makeButton)
        .fail(CairnUi.UnarchiveProjectThread, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
    })
  );

  it.effect("sits in an earlier project thread's read-only bar only", () =>
    Effect.gen(function* () {
      const earlier = yield* openBar(threadRecord({ archived: true }));

      earlier
        .expect(readOnlyBar)
        .toHaveText("This earlier project thread is read only.");

      assert.include(placedChildKeys(earlier.get(readOnlyBar)), THREAD);
      assert.deepStrictEqual(
        placedChildKeys(earlier.get(HtmlLocator.role("status"))),
        []
      );

      const archivedSubagent = yield* openBar(subagent({ archived: true }));

      archivedSubagent
        .expect(readOnlyBar)
        .toHaveText("This archived thread is read only.");

      assert.deepStrictEqual(
        placedChildKeys(archivedSubagent.get(readOnlyBar)),
        []
      );
    })
  );
});
