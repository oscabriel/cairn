import { RequestId } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import {
  IMPLEMENT_PLAN_TEXT,
  latestTodoSteps,
} from "../src/features/thread/PlanArtifacts.ts";
import { PlanImplementNoDeps } from "../src/features/thread/PlanImplement.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { TodoStepsPanelNoDeps } from "../src/features/thread/TodoStepsPanel.ts";
import { deriveFromItems } from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { parseTranscriptItems } from "../src/features/thread/TranscriptParse.ts";
import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import {
  applyEvent,
  emptyTranscript,
  NO_LIVE_TEXT,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NO_STEPS,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const PLAN = {
  title: "Rename the beds",
  markdown: "1. Rename `beds.ts` to `plots.ts`\n2. Run the tests",
};

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data: null,
  truncated: false,
});

const user = (entryId: number, text: string) =>
  item(entryId, "user", [
    { role: "user", content: text, timestamp: STARTED + entryId * 1000 },
  ]);

const call = (
  entryId: number,
  callId: string,
  name: string,
  args: TranscriptItem["content"]
) =>
  item(entryId, "assistant", [
    {
      role: "assistant",
      timestamp: STARTED + entryId * 1000,
      content: [{ type: "toolCall", id: callId, name, arguments: args }],
      stopReason: "toolUse",
    },
  ]);

const result = (
  entryId: number,
  callId: string,
  toolName: string,
  text: string,
  atMs: number = STARTED + entryId * 1000
) =>
  item(entryId, "tool_result", [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content: [{ type: "text", text }],
      isError: false,
      timestamp: atMs,
    },
  ]);

const todos = (
  ...items: ReadonlyArray<readonly [string, string]>
): TranscriptItem["content"] => ({
  items: items.map(([content, status]) => ({ content, status })),
});

const PLANNED: ReadonlyArray<TranscriptItem> = [
  user(1, "Plan the rename"),
  call(2, "call-read", "read_file", { path: "beds.ts" }),
  result(3, "call-read", "read_file", "export const beds = 1;"),
  call(
    4,
    "call-todo-1",
    "todo_write",
    todos(["Read the beds", "completed"], ["Write the plan", "in_progress"])
  ),
  result(5, "call-todo-1", "todo_write", "The todo list now has 2 steps."),
  call(
    6,
    "call-todo-2",
    "todo_write",
    todos(["Read the beds", "completed"], ["Write the plan", "completed"])
  ),
  result(7, "call-todo-2", "todo_write", "The todo list now has 2 steps."),
  call(8, "call-plan", "propose_plan", PLAN),
  result(9, "call-plan", "propose_plan", "The plan is shown."),
];

const settled: DeriveContext = {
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

const planRows = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => (row._tag === "PlanArtifact" ? [row.artifact] : []));

const transcriptOf = (items: ReadonlyArray<TranscriptItem>) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: items.length, items },
  });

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

const implement = HtmlLocator.role("button", { name: "Implement" });

describe("a turn's plan artifacts", () => {
  it("draws the plan and the newest todo list outside the fold, and counts neither as an edit", () => {
    const rows = deriveFromItems(PLANNED, settled);
    const fold = rows.find((row) => row._tag === "TurnFold");

    assert.deepStrictEqual(planRows(rows), [
      {
        _tag: "TodoList",
        callId: "call-todo-2",
        items: [
          { content: "Read the beds", status: "completed" },
          { content: "Write the plan", status: "completed" },
        ],
      },
      { _tag: "ProposedPlan", callId: "call-plan", plan: PLAN },
    ]);
    assert.strictEqual(fold?._tag, "TurnFold");
    assert.include(
      fold?._tag === "TurnFold" ? fold.label : "",
      "1 read · 3 tool calls"
    );
  });

  it("keeps a todo list whose call failed out of the transcript", () => {
    const failed = PLANNED.slice(0, 5).map((entry) =>
      entry.entryId === 5
        ? item(5, "tool_result", [
            {
              role: "toolResult",
              toolCallId: "call-todo-1",
              toolName: "todo_write",
              content: [{ type: "text", text: "Validation failed" }],
              isError: true,
              timestamp: STARTED + 5000,
            },
          ])
        : entry
    );

    assert.deepStrictEqual(planRows(deriveFromItems(failed, settled)), []);
  });
});

describe("plans under Answers only", () => {
  it("still draws the proposed plan and the todo list when the turn has no answer", () => {
    const rows = deriveFromItems(PLANNED, { ...settled, visibility: "zen" });

    assert.deepStrictEqual(
      rows.map((row) => row._tag),
      ["User", "PlanArtifact", "PlanArtifact"]
    );
    assert.deepStrictEqual(
      planRows(rows).map((artifact) => artifact._tag),
      ["TodoList", "ProposedPlan"]
    );
  });
});

const actionableOf = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) =>
    row._tag === "PlanArtifact" && row.artifact._tag === "ProposedPlan"
      ? [[row.artifact.callId, row.actionable] as const]
      : []
  );

describe("which plan Implement is offered on", () => {
  const SECOND = { title: "Rename the paths", markdown: "1. Rename the paths" };

  it("offers it on the newest plan only, and on none once the user has written after it", () => {
    const replanned = [
      ...PLANNED,
      user(10, "Rename the paths too"),
      call(11, "call-plan-2", "propose_plan", SECOND),
      result(12, "call-plan-2", "propose_plan", "The plan is shown."),
    ];
    const answered = [...replanned, user(13, "Do something else instead")];

    assert.deepStrictEqual(
      [
        actionableOf(deriveFromItems(PLANNED, settled)),
        actionableOf(deriveFromItems(replanned, settled)),
        actionableOf(deriveFromItems(answered, settled)),
      ],
      [
        [["call-plan", true]],
        [
          ["call-plan", false],
          ["call-plan-2", true],
        ],
        [
          ["call-plan", false],
          ["call-plan-2", false],
        ],
      ]
    );
  });
});

describe("a plan the user has written after", () => {
  it.effect("draws its card without Implement", () =>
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
        isProjectThread: false,
        projectRoot: Option.none(),
      });

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          transcriptOf([...PLANNED, user(10, "Leave the beds as they are")])
        )
        .expectMount(ObserveList({ id: "transcript-thread-garden" }))
        .expect(Locator.attr("data-slot", "proposed-plan"))
        .toHaveCount(1);

      assert.lengthOf(Scene.children(s.view, PlanImplementNoDeps), 0);
    })
  );
});

describe("the todo list's steps", () => {
  it("times each step from the write that started it to the write that completed it", () => {
    const steps = latestTodoSteps(
      parseTranscriptItems([
        user(1, "Tend the beds"),
        call(
          2,
          "t1",
          "todo_write",
          todos(["Water", "in_progress"], ["Weed", "pending"])
        ),
        result(3, "t1", "todo_write", "ok", STARTED + 10_000),
        call(
          4,
          "t2",
          "todo_write",
          todos(["Water", "completed"], ["Weed", "in_progress"])
        ),
        result(5, "t2", "todo_write", "ok", STARTED + 25_000),
        call(
          6,
          "t3",
          "todo_write",
          todos(
            ["Water", "completed"],
            ["Weed", "in_progress"],
            ["Mulch", "pending"]
          )
        ),
        result(7, "t3", "todo_write", "ok", STARTED + 40_000),
      ])
    );

    assert.deepStrictEqual(Option.getOrThrow(steps), {
      callId: "t3",
      steps: [
        {
          content: "Water",
          status: "completed",
          startedAtMs: Option.some(STARTED + 10_000),
          durationMs: Option.some(15_000),
        },
        {
          content: "Weed",
          status: "in_progress",
          startedAtMs: Option.some(STARTED + 25_000),
          durationMs: Option.none(),
        },
        {
          content: "Mulch",
          status: "pending",
          startedAtMs: Option.none(),
          durationMs: Option.none(),
        },
      ],
    });
  });
});

describe("the proposed plan card", () => {
  it.effect(
    "draws the plan's title, its markdown, Copy and Implement, with a title that truncates and actions that wrap on a phone",
    () =>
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
          isProjectThread: false,
          projectRoot: Option.none(),
        });
        const card = Locator.attr("data-slot", "proposed-plan");

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", transcriptOf(PLANNED))
          .expectMount(ObserveList({ id: "transcript-thread-garden" }))
          .expect(
            HtmlLocator.role("region", {
              name: "Proposed plan: Rename the beds",
            })
          )
          .toHaveCount(1)
          .expect(
            Locator.inside(
              card,
              HtmlLocator.role("heading", { name: "Rename the beds" })
            )
          )
          .toHaveCount(1)
          .expect(
            Locator.inside(
              card,
              Locator.attr("data-slot", "proposed-plan-copy")
            )
          )
          .toHaveText("Copy")
          .expect(
            Locator.inside(
              Locator.attr("data-row-tag", "PlanArtifact"),
              Locator.attr("data-slot", "todo-list")
            )
          )
          .toHaveCount(1);

        s.expect(
          Locator.inside(
            card,
            Locator.and(Locator.tag("h3"), Locator.className("truncate"))
          )
        )
          .toHaveText("Rename the beds")
          .expect(
            Locator.and(
              Locator.attr("data-slot", "proposed-plan-actions"),
              Locator.className("flex-wrap")
            )
          )
          .toHaveCount(1);

        assert.include(Locator.textOf(s.get(card)), "Run the tests");
        assert.deepStrictEqual(placedProps(s.get(card), PlanImplementNoDeps), [
          { brainId: BRAIN_A, threadId: THREAD },
        ]);
      })
  );
});

const readOnly = { mode: "read-only", allow: [] } as const;

const implementHint = Locator.attr("data-slot", "implement-hint");

describe("Implement on a plan", () => {
  it.effect(
    "asks the thread to carry the plan out and changes no permission",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PlanImplementNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.loaded("detail", detailOf(threadRecord()))
          .expect(implementHint)
          .toBeAbsent()
          .click(implement)
          .expectExact(MintId)
          .resolve(MintId, "msg-implement")
          .expectExact(SubmitTurn);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: IMPLEMENT_PLAN_TEXT,
          requestId: "msg-implement",
        });

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-implement"),
        }).expectExact();
      })
  );

  it.effect(
    "is disabled in a read-only thread, says how to go on, and sends nothing",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PlanImplementNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.loaded("detail", detailOf(threadRecord({ permissions: readOnly })))
          .expect(implement)
          .toHaveAttributes({ "aria-disabled": "true" })
          .expect(implementHint)
          .toHaveText(
            "This thread is read only. Pick a wider mode to implement the plan."
          )
          .click(implement)
          .expectIgnored()
          .expectExact();
      })
  );

  it.effect("promises no wider mode to a thread that stays read only", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanImplementNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded(
        "detail",
        detailOf(
          threadRecord({ modeCeiling: "read-only", permissions: readOnly })
        )
      )
        .expect(implementHint)
        .toHaveText(
          "This thread stays read only, so it cannot implement the plan."
        );
    })
  );

  it.effect("is not offered on an archived thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanImplementNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("detail", detailOf(threadRecord({ archived: true })))
        .expect(implement)
        .toBeAbsent();
    })
  );
});

describe("the work panel's todo list", () => {
  it.effect("shows the newest list's steps with the time each took", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TodoStepsPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("transcript", transcriptOf(PLANNED))
        .expect(
          HtmlLocator.role("heading", { name: "Todo list · 2 of 2 done" })
        )
        .toHaveCount(1)
        .expect(Locator.attr("data-slot", "todo-step"))
        .toHaveCount(2)
        .expect(Locator.attr("data-slot", "todo-step-time"))
        .toHaveText("2s");
    })
  );

  it.effect("shows nothing before the thread writes a list", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TodoStepsPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("transcript", transcriptOf(PLANNED.slice(0, 3)))
        .expect(HtmlLocator.role("region", { name: "Todo list" }))
        .toBeAbsent();
    })
  );

  it.effect("is mounted in the work panel for the thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS).loaded("detail", detailOf(threadRecord()));

      assert.deepStrictEqual(
        Scene.children(s.view, TodoStepsPanelNoDeps).map(
          (child) => child.props
        ),
        [{ brainId: BRAIN_A, threadId: THREAD }]
      );
    })
  );
});
