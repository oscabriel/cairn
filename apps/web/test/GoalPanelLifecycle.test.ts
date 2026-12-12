import type { GoalStatus } from "@cairn/domain/aggregates/Goal";
import { CriterionId } from "@cairn/domain/Ids";
import type { GoalPanel } from "@cairn/domain/views/GoalPanelView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ApprovalCardNoDeps } from "../src/features/thread/ApprovalCard.ts";
import { GoalPanelNoDeps } from "../src/features/thread/GoalPanel.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { toolSummary } from "../src/features/thread/ToolPresentation.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  criterion,
  detailOf,
  goalOf,
  NO_GOAL,
  RECEIPT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const criteria = [
  criterion(
    "criterion-tests",
    "The tests pass",
    { _tag: "command", argv: ["pnpm", "test"], expectExit: 0, timeoutSec: 600 },
    "met"
  ),
  criterion("criterion-look", "The planner looks right on a phone", {
    _tag: "user",
  }),
];

const panelOf = (
  status: GoalPanel["status"],
  goalStatus: GoalStatus = status === "met" ? "active" : status
): GoalPanel => {
  const shown = Option.getOrThrow(goalOf(criteria).state);

  return {
    ...shown,
    goal:
      shown.goal._tag === "Bound"
        ? { ...shown.goal, status: goalStatus }
        : shown.goal,
    status,
    spentSinceBound: { tokens: 1500, listMicros: 30_000, unpricedTokens: 0 },
    workedMillisSinceBound: 3 * 60_000,
  };
};

const goalIn = (status: GoalPanel["status"]) => viewOf(panelOf(status));

const button = (name: string) => HtmlLocator.role("button", { name });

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

const goalChip = Locator.attr("data-slot", "goal-chip");

describe("the goal panel's lifecycle", () => {
  it.effect(
    "shows an active goal with what was spent since binding, and pauses it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

        s.loaded("goal", goalIn("active"))
          .expect(Locator.attr("data-slot", "goal-status"))
          .toHaveText("Active")
          .expect(Locator.attr("data-slot", "goal-since-bound"))
          .toHaveText(
            "Spent since bound$0.03 · 1.5k tokensRuns worked since bound3m"
          )
          .expect(button("Resume"))
          .toBeAbsent()
          .click(button("Pause"))
          .expectExact(CairnUi.PauseGoal);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD },
        });

        s.resolve(CairnUi.PauseGoal, RECEIPT);
      })
  );

  it.effect("resumes a paused goal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

      s.loaded("goal", goalIn("paused"))
        .expect(Locator.attr("data-slot", "goal-status"))
        .toHaveText("Paused")
        .expect(button("Pause"))
        .toBeAbsent()
        .click(button("Resume"))
        .expectExact(CairnUi.ResumeGoal);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD },
      });

      s.resolve(CairnUi.ResumeGoal, RECEIPT);
    })
  );

  it.effect(
    "asks before clearing, keeps the goal on Keep, and clears it on Clear now",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

        s.loaded("goal", goalIn("active"))
          .click(button("Clear"))
          .expect(HtmlLocator.role("group", { name: "Clear the goal?" }))
          .toExist()
          .click(button("Keep"))
          .expect(HtmlLocator.role("group", { name: "Clear the goal?" }))
          .toBeAbsent()
          .click(button("Clear"))
          .click(button("Clear now"))
          .expectExact(CairnUi.ClearGoal);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD },
        });

        s.resolve(CairnUi.ClearGoal, RECEIPT)
          .expect(HtmlLocator.role("group", { name: "Clear the goal?" }))
          .toBeAbsent();
      })
  );

  it.effect(
    "keeps a cleared goal's record but offers no actions and no marking",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

        s.loaded("goal", goalIn("cleared"))
          .expect(Locator.attr("data-slot", "goal-status"))
          .toHaveText("Cleared")
          .expect(Locator.attr("data-slot", "goal-cleared"))
          .toExist()
          .expect(Locator.text("The planner looks right on a phone"))
          .toExist()
          .expect(button("Pause"))
          .toBeAbsent()
          .expect(button("Resume"))
          .toBeAbsent()
          .expect(button("Clear"))
          .toBeAbsent()
          .expect(button("Met"))
          .toBeAbsent();
      })
  );

  it.effect("reads Met once every criterion is met", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

      s.loaded("goal", goalIn("met"))
        .expect(Locator.attr("data-slot", "goal-status"))
        .toHaveText("Met")
        .expect(button("Pause"))
        .toExist();
    })
  );
});

const mounted = (goal: ReturnType<typeof goalIn>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    s.loaded("detail", detailOf(threadRecord()))
      .loaded("goal", goal)
      .keepPending("sidebar")
      .loaded(
        "transcript",
        emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
      );

    return s;
  });

describe("the goal chip", () => {
  it.effect("reads how many criteria are met while the goal is active", () =>
    Effect.gen(function* () {
      const s = yield* mounted(goalIn("active"));

      s.expect(Locator.inside(goalChip, Locator.className("truncate")))
        .toHaveText("1 of 2 met")
        .expect(Locator.attr("data-slot", "goal-chip-compact"))
        .toHaveText("1/2");
    })
  );

  it.effect("names itself the goal to a screen reader and on hover", () =>
    Effect.gen(function* () {
      const active = yield* mounted(goalIn("active"));

      active
        .expect(button("Goal: 1 of 2 met"))
        .toHaveAttribute("title", "Goal: 1 of 2 met");

      const paused = yield* mounted(goalIn("paused"));

      paused
        .expect(button("Goal: Paused"))
        .toHaveAttribute("title", "Goal: Paused");
    })
  );

  it.effect("reads Paused while the goal is paused", () =>
    Effect.gen(function* () {
      const s = yield* mounted(goalIn("paused"));

      s.expect(Locator.inside(goalChip, Locator.className("truncate")))
        .toHaveText("Paused")
        .expect(Locator.attr("data-slot", "goal-chip-compact"))
        .toHaveText("Paused");
    })
  );

  it.effect(
    "hides the label and shows the short count in a narrow header",
    () =>
      Effect.gen(function* () {
        const s = yield* mounted(goalIn("active"));

        s.expect(goalChip)
          .toHaveAttribute(
            "class",
            /@max-2xl\/header:\[&_\[data-slot=chip\]>span\.truncate\]:sr-only/u
          )
          .expect(Locator.attr("data-slot", "goal-chip-compact"))
          .toHaveAttribute("class", /(?:^|\s)hidden(?:\s|$)/u)
          .expect(Locator.attr("data-slot", "goal-chip-compact"))
          .toHaveAttribute("class", /@max-2xl\/header:inline/u);
      })
  );

  it.effect("drops the chip once the goal is cleared", () =>
    Effect.gen(function* () {
      const s = yield* mounted(goalIn("cleared"));

      s.expect(goalChip).toBeAbsent();
    })
  );
});

describe("the goal card over a bound goal", () => {
  const proposal = approvalLine(
    "tool.goal",
    approvalOf({
      _tag: "goal_criteria",
      objective: "Ship the release",
      criteria: [
        {
          id: CriterionId.make("tests"),
          text: "The test suite passes.",
          judge: { _tag: "user" },
        },
      ],
    })
  );

  const card = () =>
    HtmlScene.make(ApprovalCardNoDeps, {
      threadId: THREAD,
      approvalId: proposal.approvalId,
      approval: proposal.approval,
    });

  it.effect("warns that Accept replaces the goal already bound", () =>
    Effect.gen(function* () {
      const s = yield* card();

      s.loaded("goal", goalIn("paused"))
        .expect(Locator.attr("data-slot", "goal-replaces"))
        .toHaveText(
          "Accept replaces this thread's goal: Ship the garden planner"
        );
    })
  );

  it.effect("says nothing when the thread has no goal or it was cleared", () =>
    Effect.gen(function* () {
      const s = yield* card();

      s.loaded("goal", NO_GOAL)
        .expect(Locator.attr("data-slot", "goal-replaces"))
        .toBeAbsent()
        .loaded("goal", goalIn("cleared"))
        .expect(Locator.attr("data-slot", "goal-replaces"))
        .toBeAbsent();
    })
  );
});

describe("the propose_goal row", () => {
  it("names the objective and how many criteria it proposes", () => {
    const args = {
      objective: "Ship the release\nwith notes",
      criteria: [{ id: "tests" }, { id: "notes" }],
    };

    assert.deepStrictEqual(
      [
        toolSummary("propose_goal", args, Option.none(), true),
        toolSummary(
          "propose_goal",
          { objective: "Ship it", criteria: [{ id: "tests" }] },
          Option.none(),
          false
        ),
        toolSummary("propose_goal", {}, Option.none(), false),
      ],
      [
        "Proposing a goal: Ship the release (2 criteria)",
        "Propose a goal: Ship it (1 criterion)",
        "Propose a goal",
      ]
    );
  });
});
