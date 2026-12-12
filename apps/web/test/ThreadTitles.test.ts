import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { ProjectThreadsNoDeps } from "../src/features/shell/ProjectThreads.ts";
import {
  HeaderAction,
  headerActions,
} from "../src/features/thread/ThreadHeader.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  AT,
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NOT_ANSWERED,
  PROJECT,
  RECEIPT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const GENERATED = "Plan the spring seedling beds";

const regenerateItem = Locator.attr(
  "data-menu-item",
  HeaderAction.regenerateTitle
);

const heading = HtmlLocator.role("heading");

const menuValuesOf = (canRename: boolean) =>
  headerActions("showAll", canRename, false).map((action) => action.value);

const generatedThread = (fields: Partial<ThreadRecord> = {}): ThreadRecord =>
  threadRecord({
    title: Option.some(GENERATED),
    titleSource: Option.some("generated"),
    ...fields,
  });

const gardenSidebar = viewOf(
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
    ],
    threads: [],
    requests: [],
    goals: [],
    visits: [],
  })
);

const openThread = (isProjectThread: boolean, thread: ThreadRecord) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, {
      brainId: BRAIN_A,
      threadId: THREAD,
      sendShortcut: "enter",
      followUp: "queue",
      timestampFormat: "relative",
      toolVisibility: "showAll",
      panel: "none",
      keyboardScope: "page",
      overlayActive: false,
      isProjectThread,
      projectRoot: Option.none(),
    });

    return s
      .loaded("detail", detailOf(thread))
      .loaded("goal", NO_GOAL)
      .loaded("sidebar", gardenSidebar)
      .loaded(
        "transcript",
        emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
      );
  });

describe("the thread menu's Regenerate title", () => {
  it("sits under Rename thread wherever renaming is offered, and nowhere else", () => {
    assert.deepStrictEqual(
      [
        menuValuesOf(true).slice(0, 2),
        menuValuesOf(false).includes("regenerate-title"),
      ],
      [[HeaderAction.rename, HeaderAction.regenerateTitle], false]
    );
  });

  it.effect("sends RegenerateTitle for the open thread", () =>
    Effect.gen(function* () {
      const s = yield* openThread(false, generatedThread());

      s.expect(regenerateItem)
        .toExist()
        .childEmit(
          KitMenu,
          "thread-menu",
          MenuEvents.Picked({ value: HeaderAction.regenerateTitle })
        )
        .expectExact(CairnUi.RegenerateTitle);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD },
      });

      s.resolve(CairnUi.RegenerateTitle, RECEIPT)
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    })
  );

  it.effect("says why when the brain does not take it", () =>
    Effect.gen(function* () {
      const s = yield* openThread(false, generatedThread());

      s.childEmit(
        KitMenu,
        "thread-menu",
        MenuEvents.Picked({ value: HeaderAction.regenerateTitle })
      )
        .fail(CairnUi.RegenerateTitle, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
    })
  );

  it.effect("is not offered on the project thread or an archived thread", () =>
    Effect.gen(function* () {
      const project = yield* openThread(true, generatedThread());

      project.expect(regenerateItem).toBeAbsent();

      const archived = yield* openThread(
        false,
        generatedThread({ archived: true })
      );

      archived.expect(regenerateItem).toBeAbsent();
    })
  );
});

describe("a generated title in the header", () => {
  it.effect(
    "names a scratch or other thread, and keeps truncating at narrow widths",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(false, generatedThread());

        s.expect(heading)
          .toHaveText(GENERATED)
          .expect(Locator.and(heading, Locator.className("min-w-16")))
          .toExist()
          .expect(Locator.and(heading, Locator.className("truncate")))
          .toExist();
      })
  );

  it.effect("leaves the project thread's header naming its project", () =>
    Effect.gen(function* () {
      const s = yield* openThread(true, generatedThread());

      s.expect(heading).toHaveText("Garden");
    })
  );
});

const titledRoot: ThreadRow = {
  threadId: THREAD,
  title: Option.some(Title.make(GENERATED)),
  model: Option.none(),
  relation: Option.none(),
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  resting: false,
  pendingRequests: NonNegativeInt.make(0),
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
};

const gardenRow: ProjectRow = {
  projectId: PROJECT,
  title: Title.make("Garden"),
  isScratch: false,
  projectThread: Option.some(titledRoot),
  topLevel: [titledRoot],
  managed: [],
  liveCount: NonNegativeInt.make(0),
  restingCount: NonNegativeInt.make(0),
  earlierCount: NonNegativeInt.make(0),
  pendingRequests: NonNegativeInt.make(0),
  needsYou: false,
};

describe("the project thread's row", () => {
  it.effect(
    "stays the project thread's row when the thread has a generated title",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          brainId: BRAIN_A,
          row: gardenRow,
          activeThreadId: Option.some(THREAD),
        });
        const row = Locator.attr("data-thread", THREAD);

        s.expect(Locator.inside(row, Locator.text("Project thread")))
          .toExist()
          .expect(Locator.inside(row, Locator.text(GENERATED)))
          .toBeAbsent();
      })
  );
});
