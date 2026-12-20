import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { RunId, ThreadId } from "@cairn/domain/Ids";
import type { RunActivity } from "@cairn/domain/Types";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import { describeThreadState } from "../src/features/Describe.ts";
import type { ThreadStateInput } from "../src/features/Describe.ts";
import { ProjectThreadsNoDeps } from "../src/features/shell/ProjectThreads.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import {
  canMarkThreadUnread,
  HeaderAction,
} from "../src/features/thread/ThreadHeader.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import {
  ThreadVisitsEvents,
  ThreadVisitsNoDeps,
} from "../src/features/thread/ThreadVisits.ts";
import type { ShownThread } from "../src/features/thread/ThreadVisits.ts";
import {
  deriveFromItems,
  withVisitLine,
} from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  applyEvent,
  emptyTranscript,
  NO_LIVE_TEXT,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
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

const RUN = RunId.make("run-garden-1");

const NEXT_RUN = RunId.make("run-garden-2");

const CHILD = ThreadId.make("thread-seedlings");

const STARTED = 1_765_000_000_000;

const minutesAfter = (minutes: number) => DateTime.add(AT, { minutes });

const quiet: ThreadStateInput = {
  standing: Option.none(),
  activity: "idle",
  failure: Option.none(),
  couldNotStart: false,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
};

const wordOf = (input: Partial<ThreadStateInput>) =>
  describeThreadState({ ...quiet, ...input });

const runOf = (
  activity: RunActivity,
  runId: Option.Option<RunId> = Option.some(RUN),
  endedAt: Option.Option<DateTime.Utc> = Option.some(minutesAfter(5))
): ThreadRecord["run"] => ({
  activity,
  runId,
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.some(minutesAfter(1)),
  endedAt,
});

const shownThread = (fields: Partial<ShownThread> = {}): ShownThread => ({
  threadId: THREAD,
  projectId: PROJECT,
  lineage: Option.none(),
  title: Option.some("Garden planner"),
  model: Option.none(),
  run: runOf("idle"),
  requestedAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  lastVisitedAt: Option.some(minutesAfter(2)),
  ...fields,
});

const sidebarWith = (shown: ReadonlyArray<ShownThread>): ShellSidebar =>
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
    threads: shown.map(({ lastVisitedAt: _visit, ...thread }) => thread),
    requests: [],
    goals: [],
    visits: shown.flatMap((thread) =>
      Option.toArray(
        Option.map(thread.lastVisitedAt, (lastVisitedAt) => ({
          threadId: thread.threadId,
          lastVisitedAt,
        }))
      )
    ),
  });

const openVisits = () =>
  HtmlScene.make(ThreadVisitsNoDeps, { threadId: THREAD });

const visitArgs = { input: { threadId: THREAD } };

const openedAfterSecondMinute = ThreadVisitsEvents.OpenedUnseen({
  lastVisitMs: DateTime.toEpochMillis(minutesAfter(2)),
});

describe("the thread-state words", () => {
  it("tells each state apart, requests first", () => {
    assert.deepStrictEqual(
      [
        wordOf({ requestKinds: ["tool_gate"] }),
        wordOf({ requestKinds: ["question"] }),
        wordOf({ requestKinds: ["question", "subagent_brief"] }),
        wordOf({ activity: "working", requestKinds: ["question"] }),
        wordOf({ activity: "preparing" }),
        wordOf({ activity: "working", unseen: true }),
        wordOf({ activity: "failed", failure: Option.some("usage_limit") }),
        wordOf({ activity: "failed", failure: Option.some("provider_error") }),
        wordOf({ activity: "failed", unseen: true, liveChildren: 2 }),
        wordOf({ liveChildren: 2, unseen: true }),
        wordOf({ unseen: true }),
        wordOf({}),
        wordOf({ activity: "stopped" }),
      ].map((state) => `${state.word}/${state.tone}`),
      [
        "Needs approval/waiting",
        "Needs answer/waiting",
        "Needs approval/waiting",
        "Needs answer/waiting",
        "Preparing/working",
        "Working/working",
        "Limited/failed",
        "Failed/failed",
        "Failed/failed",
        "Waiting on subagents/working",
        "Completed/done",
        "Settled/neutral",
        "Settled/neutral",
      ]
    );
  });
});

describe("visiting an unseen thread", () => {
  it.effect("sends MarkThreadVisited once for the run it saw", () =>
    Effect.gen(function* () {
      const s = yield* openVisits();
      const unseen = viewOf(sidebarWith([shownThread()]));

      s.loaded("sidebar", unseen)
        .visibility(true)
        .emitted(openedAfterSecondMinute)
        .expectExact(CairnUi.MarkThreadVisited);
      assert.deepStrictEqual(s.pending[0]?.command.args, visitArgs);

      s.resolve(CairnUi.MarkThreadVisited, RECEIPT)
        .loaded("sidebar", {
          ...viewOf(sidebarWith([shownThread()])),
          cursor: 2,
        })
        .expectNone()
        .loaded(
          "sidebar",
          viewOf(
            sidebarWith([
              shownThread({ lastVisitedAt: Option.some(minutesAfter(6)) }),
            ])
          )
        )
        .expectNone()
        .loaded(
          "sidebar",
          viewOf(
            sidebarWith([
              shownThread({
                run: runOf(
                  "idle",
                  Option.some(NEXT_RUN),
                  Option.some(minutesAfter(9))
                ),
                lastVisitedAt: Option.some(minutesAfter(6)),
              }),
            ])
          )
        )
        .expectExact(CairnUi.MarkThreadVisited)
        .resolve(CairnUi.MarkThreadVisited, RECEIPT);
    })
  );

  it.effect(
    "keeps a Mark unread on a thread that was already seen when it opened",
    () =>
      Effect.gen(function* () {
        const s = yield* openVisits();

        s.loaded(
          "sidebar",
          viewOf(
            sidebarWith([
              shownThread({ lastVisitedAt: Option.some(minutesAfter(6)) }),
            ])
          )
        )
          .visibility(true)
          .expectNone()
          .loaded(
            "sidebar",
            viewOf(
              sidebarWith([
                shownThread({
                  lastVisitedAt: Option.some(
                    DateTime.subtract(minutesAfter(5), { milliseconds: 1 })
                  ),
                }),
              ])
            )
          )
          .expectNone()
          .loaded(
            "sidebar",
            viewOf(
              sidebarWith([
                shownThread({
                  run: runOf(
                    "idle",
                    Option.some(NEXT_RUN),
                    Option.some(minutesAfter(9))
                  ),
                  lastVisitedAt: Option.some(minutesAfter(6)),
                }),
              ])
            )
          )
          .emitted(
            ThreadVisitsEvents.OpenedUnseen({
              lastVisitMs: DateTime.toEpochMillis(minutesAfter(6)),
            })
          )
          .expectExact(CairnUi.MarkThreadVisited)
          .resolve(CairnUi.MarkThreadVisited, RECEIPT);
      })
  );

  it.effect("sends the visit again after one fails", () =>
    Effect.gen(function* () {
      const s = yield* openVisits();

      s.loaded("sidebar", viewOf(sidebarWith([shownThread()])))
        .visibility(true)
        .emitted(openedAfterSecondMinute)
        .expectExact(CairnUi.MarkThreadVisited)
        .fail(CairnUi.MarkThreadVisited, NOT_ANSWERED)
        .loaded("sidebar", {
          ...viewOf(sidebarWith([shownThread()])),
          cursor: 2,
        })
        .expectExact(CairnUi.MarkThreadVisited)
        .resolve(CairnUi.MarkThreadVisited, RECEIPT);
    })
  );

  it.effect("waits while the page is hidden", () =>
    Effect.gen(function* () {
      const s = yield* openVisits();

      s.loaded("sidebar", viewOf(sidebarWith([shownThread()])))
        .visibility(false)
        .expectNone()
        .visibility(true)
        .emitted(openedAfterSecondMinute)
        .expectExact(CairnUi.MarkThreadVisited)
        .resolve(CairnUi.MarkThreadVisited, RECEIPT);
    })
  );

  it.effect("sends nothing for a thread with nothing unseen", () =>
    Effect.gen(function* () {
      const s = yield* openVisits();

      s.loaded(
        "sidebar",
        viewOf(
          sidebarWith([
            shownThread({ lastVisitedAt: Option.some(minutesAfter(6)) }),
            shownThread({
              threadId: CHILD,
              lineage: Option.some({
                parentThreadId: THREAD,
                rootThreadId: THREAD,
                relation: "subagent",
              }),
              lastVisitedAt: Option.none(),
            }),
          ])
        )
      )
        .visibility(true)
        .expectNone();

      const child = yield* HtmlScene.make(ThreadVisitsNoDeps, {
        threadId: CHILD,
      });

      child
        .loaded(
          "sidebar",
          viewOf(
            sidebarWith([
              shownThread({
                threadId: CHILD,
                lineage: Option.some({
                  parentThreadId: THREAD,
                  rootThreadId: THREAD,
                  relation: "subagent",
                }),
                lastVisitedAt: Option.none(),
              }),
            ])
          )
        )
        .visibility(true)
        .expectNone();
    })
  );

  it.effect(
    "hands the thread view where the last visit ended, unless the run was watched",
    () =>
      Effect.gen(function* () {
        const opened = yield* openVisits();

        opened
          .loaded("sidebar", viewOf(sidebarWith([shownThread()])))
          .visibility(true)
          .emitted(openedAfterSecondMinute)
          .resolve(CairnUi.MarkThreadVisited, RECEIPT);

        const watched = yield* openVisits();

        watched
          .loaded(
            "sidebar",
            viewOf(
              sidebarWith([
                shownThread({ run: runOf("working", Option.some(RUN)) }),
              ])
            )
          )
          .visibility(true)
          .loaded("sidebar", viewOf(sidebarWith([shownThread()])))
          .expectExact(CairnUi.MarkThreadVisited)
          .resolve(CairnUi.MarkThreadVisited, RECEIPT);

        assert.deepStrictEqual(watched.current.emitted, []);
      })
  );
});

const unseenRow = (fields: Partial<ThreadRow> = {}): ThreadRow => ({
  threadId: THREAD,
  title: Option.some("Garden planner"),
  model: Option.none(),
  relation: Option.none(),
  run: runOf("idle"),
  resting: true,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: true,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  ...fields,
});

const projectRow = (thread: ThreadRow): ProjectRow => ({
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.some(thread),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: thread.unseen,
});

const unreadMark = Locator.attr("data-slot", "unread-mark");

const threadRow = Locator.attr("data-thread", THREAD);

describe("the unread mark", () => {
  it.effect("draws on an unseen project thread's row with its word", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row: projectRow(unseenRow()),
        activeThreadId: Option.none(),
      });

      s.expect(threadRow)
        .toHaveAttributes({ "data-state": "completed", "data-unseen": "true" })
        .expect(Locator.inside(threadRow, unreadMark))
        .toExist()
        .expect(Locator.text("Completed"))
        .toExist()
        .props({
          brainId: BRAIN_A,
          row: projectRow(unseenRow({ unseen: false })),
          activeThreadId: Option.none(),
        })
        .expect(unreadMark)
        .toBeAbsent()
        .expect(threadRow)
        .toHaveAttribute("data-unseen", false);
    })
  );

  it.effect("draws on the project's rail bubble", () =>
    Effect.gen(function* () {
      const bubble = Locator.and(
        Locator.attr("data-slot", "project-bubble"),
        Locator.attr("data-project", PROJECT)
      );
      const s = yield* HtmlScene.make(ShellFrameNoDeps, {
        brainId: BRAIN_A,
        brains: [],
        route: Route.BrainHome({ brainId: BRAIN_A }),
        panel: "none",
        overlay: "none",
        clientSettings: DEFAULT_SETTINGS,
        brainUrl: "https://attic.example",
      });

      s.loaded(
        "sidebar",
        viewOf({
          ...sidebarWith([shownThread()]),
          rows: [projectRow(unseenRow())],
        })
      )
        .expect(bubble)
        .toHaveAttribute("aria-label", "Garden, needs you")
        .expect(Locator.inside(bubble, unreadMark))
        .toExist()
        .loaded(
          "sidebar",
          viewOf({
            ...sidebarWith([shownThread()]),
            rows: [projectRow(unseenRow({ unseen: false }))],
          })
        )
        .expect(Locator.inside(bubble, unreadMark))
        .toBeAbsent();
    })
  );
});

const userAt = (entryId: number, text: string, at: number): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [{ role: "user", content: text, timestamp: at }],
  data: null,
  truncated: false,
});

const assistantAt = (
  entryId: number,
  text: string,
  at: number
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "message",
  role: "assistant",
  from: null,
  content: [
    {
      role: "assistant",
      content: [{ type: "text", text }],
      timestamp: at,
      model: "claude-sonnet-5-5",
      stopReason: "stop",
      usage: { input: 10, output: 10, cost: { total: 0 } },
    },
  ],
  data: null,
  truncated: false,
});

const twoTurns: ReadonlyArray<TranscriptItem> = [
  userAt(1, "Plan the raised beds", STARTED),
  assistantAt(2, "Three beds along the south fence.", STARTED + 1000),
  userAt(3, "And the beans?", STARTED + 60_000),
  assistantAt(4, "North.", STARTED + 61_000),
];

const settledContext: DeriveContext = {
  phase: "idle",
  runStartedAtMs: Option.none(),
  live: NO_LIVE_TEXT,
  approvals: [],
  children: [],
  visibility: "showAll",
  expandedTurns: new Set(),
  expandedGroups: new Set(),
  expandAll: false,
  outbox: [],
};

const shape = (rows: ReadonlyArray<TimelineRow>) =>
  rows.map((row) =>
    row._tag === "User" || row._tag === "Assistant"
      ? `${row._tag}:${row.text}`
      : row._tag
  );

describe("the visit line", () => {
  const rows = deriveFromItems(twoTurns, settledContext);

  it("sits before the first entry newer than the last visit", () => {
    assert.deepStrictEqual(
      shape(withVisitLine(rows, Option.some(STARTED + 30_000))),
      [
        "User:Plan the raised beds",
        "Assistant:Three beds along the south fence.",
        "VisitLine",
        "User:And the beans?",
        "Assistant:North.",
      ]
    );
    assert.deepStrictEqual(
      shape(withVisitLine(rows, Option.some(STARTED + 60_500))).indexOf(
        "VisitLine"
      ),
      3
    );
  });

  it("draws nothing when everything or nothing is newer, or no visit is known", () => {
    assert.deepStrictEqual(
      [
        withVisitLine(rows, Option.some(STARTED - 1)),
        withVisitLine(rows, Option.some(STARTED + 61_000)),
        withVisitLine(rows, Option.none()),
      ].map((placed) => placed === rows),
      [true, true, true]
    );
  });

  it.effect("shows in the open thread once its visits say where it ended", () =>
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
        isProjectThread: true,
        projectRoot: Option.none(),
      });
      const line = Locator.attr("data-slot", "visit-line");

      s.loaded("detail", detailOf(threadRecord({ run: runOf("idle") })))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
            _tag: "Snapshot",
            window: {
              entriesOffset: 0,
              activeEntries: twoTurns.length,
              items: twoTurns,
            },
          })
        )
        .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
        .expect(line)
        .toBeAbsent()
        .childEmit(
          ThreadVisitsNoDeps,
          THREAD,
          ThreadVisitsEvents.OpenedUnseen({ lastVisitMs: STARTED + 30_000 })
        )
        .expect(line)
        .toHaveText("New since your last visit");
    })
  );
});

describe("Mark unread", () => {
  it("is offered on a settled project or scratch thread only", () => {
    assert.deepStrictEqual(
      [
        threadRecord({ run: runOf("idle") }),
        threadRecord({ run: runOf("failed") }),
        threadRecord({
          run: runOf("working", Option.some(RUN), Option.none()),
        }),
        threadRecord({ run: runOf("stopped") }),
        threadRecord({ run: runOf("idle", Option.none(), Option.none()) }),
        threadRecord({ run: runOf("idle"), archived: true }),
        threadRecord({
          run: runOf("idle"),
          lineage: Option.some({
            parentThreadId: CHILD,
            rootThreadId: CHILD,
            relation: "subagent",
          }),
        }),
      ].map((thread) => canMarkThreadUnread(Option.some(thread))),
      [true, true, false, false, false, false, false]
    );
  });

  it.effect("sends MarkThreadUnread from the thread's menu", () =>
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
        isProjectThread: true,
        projectRoot: Option.none(),
      });

      s.loaded("detail", detailOf(threadRecord({ run: runOf("idle") })))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
        )
        .expect(Locator.attr("data-menu-item", HeaderAction.markUnread))
        .toExist()
        .childEmit(
          KitMenu,
          "thread-menu",
          MenuEvents.Picked({ value: HeaderAction.markUnread })
        )
        .expectExact(CairnUi.MarkThreadUnread);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD },
      });

      s.resolve(CairnUi.MarkThreadUnread, RECEIPT);
    })
  );
});
