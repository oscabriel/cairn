// The goal chip and panel (plan 6H): what they read from the thread's `cairn.goal` and approvals,
// what they draw (the chip's count equal to the document's met criteria, each criterion's state,
// judge and evidence, Met and Not met only on a user's criterion), what the controls send, and the
// shell update's side of it (one mark per criterion at a time, a failed mark said, one side panel at
// a time). The project thread's row in the sidebar counts its goal from the row's tally.

import { rowId, shellRow } from "@cairn/client-logic/ShellRowTestKit";
import type { ShellSnapshot, ThreadShell } from "@cairn/protocol/Shell";
import { assert, describe, it } from "@effect/vitest";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { AppRoute } from "../Route.ts";
import type { GoalInputs } from "./Goal.ts";
import { GOAL_PANEL_ID, goalChipView, goalInputsOf } from "./Goal.ts";
import { goalPanelView } from "./GoalPanel.ts";
import { Message } from "./Message.ts";
import type { GoalPanelState } from "./Model.ts";
import { initial, initialGoalPanel, initialWork } from "./Model.ts";
import { onProjectThread, PROJECT_THREAD, SHELL } from "./ShellFixtures.ts";
import { containing, runDrawn, sentBy } from "./ShellTestKit.ts";
import type { DrawnScene } from "./ShellTestKit.ts";
import { sidebarList } from "./Sidebar.ts";
import { update } from "./Update.ts";
import { sidebarContentOf } from "./View.ts";

const GOAL_THREAD = 1;

type Json = Schema.Json;

const verdict = (ok: boolean, judge: Json, evidence: Json): Json => ({
  at: 20,
  ok,
  judge,
  evidence,
  runId: ok ? "judge-7" : "judge-8",
});

const COMMAND: Json = {
  kind: "command",
  argv: ["pnpm", "test"],
  expectExit: 0,
  timeoutSec: 600,
};

const MODEL: Json = {
  kind: "model",
  spec: "opencode-go/gpt-6-luna",
  rubric: "The README says how to run it",
};

const NO_EVIDENCE = { exit: null, tail: null, sha: null, model: null };

const criterion = (
  id: string,
  text: string,
  judge: Json,
  state: "open" | "met" | "failed",
  found: Json = null
): Json => ({
  id,
  text,
  judge,
  state,
  verdict: found,
  tries: found === null ? 0 : 1,
  changedAt: 10,
});

/** A goal of four criteria: a command met, a model's not met, the user's and another open. */
const GOAL_DOC: Json = {
  objective: "Ship the parser",
  criteria: [
    criterion(
      "c1",
      "Tests pass",
      COMMAND,
      "met",
      verdict(true, COMMAND, {
        exit: 0,
        tail: "12 passed",
        sha: "0123456789abcdef",
        model: null,
        note: null,
      })
    ),
    criterion(
      "c2",
      "The README says how to run it",
      MODEL,
      "failed",
      verdict(false, MODEL, {
        ...NO_EVIDENCE,
        model: "opencode-go/gpt-6-luna",
        note: "NOT MET. It names no command.",
      })
    ),
    criterion("c3", "The user likes the output", { kind: "user" }, "open"),
    criterion("c4", "Lint is clean", COMMAND, "open"),
  ],
  envelope: null,
  closedAt: null,
  closedBy: null,
};

const shellOf = (threads: ReadonlyArray<ThreadShell>): ShellSnapshot => ({
  snapshotSequence: 1,
  projects: [],
  threads,
});

/** The goal's inputs for `open`, read the way the layout reads them. */
const inputsOf = (
  open: number,
  docs: Readonly<Record<string, Json>>,
  threads: ReadonlyArray<ThreadShell> = [shellRow(GOAL_THREAD)]
): Option.Option<GoalInputs> =>
  goalInputsOf({
    route: AppRoute.Thread({ params: { threadId: rowId(open) } }),
    shell: Option.some(shellOf(threads)),
    thread: Option.some({ threadId: rowId(open), docs }),
  });

const describeSent = (message: Message): string =>
  Predicate.isTagged(message, "ClickedMarkCriterion")
    ? `Mark:${message.criterionId}:${String(message.ok)}`
    : message._tag;

/** Runs `steps` over the chip and the panel, drawn from `inputs` with the panel `goal`. */
const runGoal = (
  inputs: Option.Option<GoalInputs>,
  goal: Partial<GoalPanelState>,
  steps: (scene: DrawnScene) => void,
  isWide = true
) => {
  const panel: GoalPanelState = { ...initialGoalPanel, isOpen: true, ...goal };

  runDrawn(
    (h) => [
      goalChipView(h, panel, { inputs, isWide }),
      goalPanelView(h, panel, { inputs, isWide }),
    ],
    steps
  );
};

/** The Messages the scene's views sent, each in a word. */
const sentWords = (scene: DrawnScene): string =>
  sentBy(scene).map(describeSent).join(",");

const row = (id: string) =>
  Locator.and(
    Locator.testId("goal-criterion"),
    Locator.attr("data-criterion-id", id)
  );

const inRow = (id: string, testId: string) =>
  Locator.inside(Locator.attr("data-criterion-id", id), Locator.testId(testId));

const chip = Locator.testId("goal-chip");

const goalInputs = inputsOf(GOAL_THREAD, { "cairn.goal": GOAL_DOC });

describe("what the goal chip reads", () => {
  it("shows nothing off a thread, or for a thread with no criteria", () => {
    assert.isTrue(
      Option.isNone(
        goalInputsOf({
          route: AppRoute.Hero(),
          shell: Option.some(shellOf([shellRow(GOAL_THREAD)])),
          thread: Option.none(),
        })
      )
    );
    assert.isTrue(Option.isNone(inputsOf(GOAL_THREAD, {})));
    assert.isTrue(
      Option.isNone(
        inputsOf(GOAL_THREAD, {
          "cairn.goal": {
            objective: "Nothing yet",
            criteria: [],
            envelope: null,
            closedAt: null,
            closedBy: null,
          },
        })
      )
    );
  });

  it("counts the document's criteria, not the row's", () => {
    // The row still says nothing is met (its tally arrives on its own); the chip reads the record.
    const stale = shellRow(GOAL_THREAD, {
      goal: Option.some({ total: 4, met: 0, failed: 0 }),
    });

    const inputs = Option.getOrThrow(
      inputsOf(GOAL_THREAD, { "cairn.goal": GOAL_DOC }, [stale])
    );

    assert.deepStrictEqual(inputs.tally, { total: 4, met: 1, failed: 1 });
    assert.strictEqual(inputs.progress.line, "1 of 4 criteria met, 1 not met");
  });

  it("keeps one inputs object while the shell and documents are the same", () => {
    const shell = Option.some(shellOf([shellRow(GOAL_THREAD)]));

    const thread = Option.some({
      threadId: rowId(GOAL_THREAD),
      docs: { "cairn.goal": GOAL_DOC },
    });

    const read = () =>
      goalInputsOf({
        route: AppRoute.Thread({ params: { threadId: rowId(GOAL_THREAD) } }),
        shell,
        thread,
      });

    assert.strictEqual(read(), read());
  });
});

describe("the goal chip and panel", () => {
  it("draws the chip's count from the records and each criterion as its verdict left it", () => {
    runGoal(goalInputs, {}, (scene) => {
      scene
        .expect(chip)
        .toHaveAttributes({
          "data-met": "1",
          "data-total": "4",
          "data-state": "failed",
          "aria-label": "Goal: 1 of 4 met, 1 not met",
        })
        .expect(Locator.testId("goal-objective"))
        .toHaveText("Ship the parser")
        .expect(Locator.testId("goal-criterion"))
        .toHaveCount(4)
        .expect(row("c1"))
        .toHaveAttribute("data-state", "met")
        .expect(row("c1"))
        .toHaveText(containing("Met"))
        .expect(row("c1"))
        .toHaveText(containing("Judged by Command: pnpm test"))
        .expect(row("c1"))
        .toHaveText(containing("Exit 0"))
        .expect(row("c1"))
        .toHaveText(containing("12 passed"))
        .expect(row("c2"))
        .toHaveAttribute("data-state", "failed")
        .expect(row("c2"))
        .toHaveText(containing("Not met"))
        .expect(row("c2"))
        .toHaveText(containing("Judged by Model: opencode-go/gpt-6-luna"))
        .expect(row("c2"))
        .toHaveText(containing("Judged by opencode-go/gpt-6-luna"))
        .expect(row("c3"))
        .toHaveAttribute("data-state", "open")
        .expect(row("c3"))
        .toHaveText(containing("Judged by You"))
        // Only the user's criterion takes a mark; a command's and a model's are their runs'.
        .expect(Locator.testId("goal-mark-met"))
        .toHaveCount(1)
        .expect(inRow("c3", "goal-mark-met"))
        .toHaveAttribute("aria-pressed", "false")
        .click(inRow("c3", "goal-mark-met"))
        .click(inRow("c3", "goal-mark-not-met"));

      assert.strictEqual(sentWords(scene), "Mark:c3:true,Mark:c3:false");
      assert.lengthOf(scene.pending, 0);
    });
  });

  it("presses the mark the user's verdict holds, and takes no tap while a mark is out", () => {
    const marked = inputsOf(GOAL_THREAD, {
      "cairn.goal": {
        objective: "Ship the parser",
        envelope: null,
        closedAt: null,
        closedBy: null,
        criteria: [
          criterion(
            "c3",
            "The user likes the output",
            { kind: "user" },
            "met",
            verdict(true, { kind: "user" }, { ...NO_EVIDENCE, note: null })
          ),
        ],
      },
    });

    runGoal(marked, {}, (scene) => {
      scene
        .expect(chip)
        .toHaveAttribute("data-state", "met")
        .expect(Locator.testId("goal-mark-met"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.testId("goal-mark-not-met"))
        .toHaveAttribute("aria-pressed", "false");

      assert.lengthOf(scene.pending, 0);
    });

    runGoal(marked, { marking: ["c3"] }, (scene) => {
      scene
        .expect(Locator.testId("goal-mark-met"))
        .toHaveAttributes({ "aria-busy": "true", "aria-disabled": "true" })
        .expect(Locator.testId("goal-mark-not-met"))
        .toHaveAttribute("aria-disabled", "true")
        .click(Locator.testId("goal-mark-met"))
        .expectIgnored()
        .expectDefaultPrevented();

      assert.strictEqual(sentWords(scene), "");
      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws only the chip while closed; a column from lg, a modal sheet below, closed from its button and the scrim", () => {
    runGoal(goalInputs, { isOpen: false }, (scene) => {
      scene
        .expect(Locator.testId("goal-panel"))
        .toBeAbsent()
        .expect(chip)
        .toHaveAttribute("aria-expanded", "false")
        .click(chip);

      assert.strictEqual(sentWords(scene), "ClickedGoal");
    });

    // A column beside the chat from lg, not modal.
    runGoal(goalInputs, {}, (scene) => {
      scene
        .expect(HtmlLocator.role("complementary", { name: "Goal" }))
        .toExist()
        .expect(Locator.testId("goal-scrim"))
        .toBeAbsent()
        .click(Locator.testId("goal-close"));

      assert.strictEqual(sentWords(scene), "ClickedCloseGoal");
    });

    // Under lg a modal sheet over a scrim, closed from its button and the scrim (U-12).
    runGoal(
      goalInputs,
      {},
      (scene) => {
        scene
          .expect(
            Locator.and(Locator.tag("div"), Locator.attr("id", "goal-panel"))
          )
          .toHaveAttributes({ role: "dialog", "aria-modal": "true" })
          .expect(Locator.testId("goal-close"))
          .toExist()
          .expect(Locator.testId("goal-scrim"))
          .toExist()
          .childEmit(
            Dialog,
            GOAL_PANEL_ID,
            DialogEvents.RequestedClose({ reason: "close-press" })
          )
          .childEmit(
            Dialog,
            GOAL_PANEL_ID,
            DialogEvents.RequestedClose({ reason: "outside-press" })
          );

        assert.strictEqual(
          sentWords(scene),
          "ClickedCloseGoal,ClickedCloseGoal"
        );
      },
      false
    );
  });

  it("says why a mark failed, and dismisses it", () => {
    runGoal(
      goalInputs,
      { failure: Option.some("The mark did not reach Cairn.") },
      (scene) => {
        scene
          .expect(Locator.testId("goal-failure"))
          .toHaveText(containing("The mark did not reach Cairn."))
          .click(HtmlLocator.role("button", { name: "Dismiss" }));

        assert.strictEqual(sentWords(scene), "ClickedDismissGoalFailure");
      }
    );
  });
});

describe("the shell's update for the goal panel", () => {
  const mark = Message.ClickedMarkCriterion({
    threadId: rowId(GOAL_THREAD),
    criterionId: "c3",
    ok: true,
  });

  it("sends one mark per criterion at a time, and lets it go once answered", () => {
    const first = update(initial, mark);

    assert.deepStrictEqual(first.model.goal.marking, ["c3"]);
    assert.strictEqual(first.commands?.length, 1);
    assert.strictEqual(update(first.model, mark).commands?.length ?? 0, 0);

    const answered = update(
      first.model,
      Message.MarkedCriterion({ criterionId: "c3" })
    ).model;

    assert.deepStrictEqual(answered.goal.marking, []);
    assert.strictEqual(update(answered, mark).commands?.length, 1);
  });

  it("says why a mark failed and offers it again", () => {
    const failed = update(
      update(initial, mark).model,
      Message.FailedMarkCriterion({
        criterionId: "c3",
        message: "Cairn is reconnecting. Mark it again once it is back.",
      })
    ).model;

    assert.deepStrictEqual(failed.goal.marking, []);
    assert.deepStrictEqual(
      failed.goal.failure,
      Option.some("Cairn is reconnecting. Mark it again once it is back.")
    );
    assert.isTrue(
      Option.isNone(
        update(failed, Message.ClickedDismissGoalFailure()).model.goal.failure
      )
    );
  });

  it("shows one side panel at a time", () => {
    const working = { ...initial, work: { ...initialWork, isOpen: true } };
    const goal = update(working, Message.ClickedGoal()).model;

    assert.isTrue(goal.goal.isOpen);
    assert.isFalse(goal.work.isOpen);

    const work = update(goal, Message.ClickedWork()).model;

    assert.isTrue(work.work.isOpen);
    assert.isFalse(work.goal.isOpen);
    assert.isFalse(update(goal, Message.ClickedCloseGoal()).model.goal.isOpen);
  });
});

/** Runs `steps` over the sidebar list on the project thread, its row's goal tally `goal`. */
const runListWith = (
  goal: ThreadShell["goal"],
  steps: (scene: DrawnScene) => void
) => {
  const shell = {
    ...SHELL,
    threads: SHELL.threads.map((thread) =>
      thread.id === PROJECT_THREAD ? { ...thread, goal } : thread
    ),
  };

  const content = sidebarContentOf({
    ...onProjectThread,
    context: { ...onProjectThread.context, shell: Option.some(shell) },
  });

  runDrawn((h) => [sidebarList(h, content)], steps);
};

describe("the project thread's row", () => {
  it("counts its goal from the row's tally, and says nothing without one", () => {
    runListWith(Option.some({ total: 4, met: 2, failed: 1 }), (scene) => {
      scene
        .expect(Locator.testId("shell-goal-tally"))
        .toHaveText("2/4 met")
        .expect(Locator.testId("shell-goal-tally"))
        .toHaveAttribute("title", "Goal: 2 of 4 met, 1 not met");

      assert.lengthOf(scene.pending, 0);
    });

    runListWith(Option.none(), (scene) => {
      scene
        .expect(Locator.testId("shell-project-thread"))
        .toExist()
        .expect(Locator.testId("shell-goal-tally"))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });
});
