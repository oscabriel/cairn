import { CriterionId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import {
  DisplayText,
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
  HandName,
  HandPath,
  ScriptHash,
  ToolName,
} from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
} from "../src/features/thread/ApprovalCard.ts";
import { GoalPanelNoDeps } from "../src/features/thread/GoalPanel.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import { ReadOnlyBarNoDeps } from "../src/features/thread/ReadOnlyBar.ts";
import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import {
  SidePanelEvents,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import {
  HeaderAction,
  showsChanges,
} from "../src/features/thread/ThreadHeader.ts";
import {
  ThreadViewEvents,
  ThreadViewNoDeps,
  toolOutputRevision,
} from "../src/features/thread/ThreadView.ts";
import {
  parentLabel,
  WorkPanelNoDeps,
} from "../src/features/thread/WorkPanel.ts";
import { LoadEarlierTranscript } from "../src/queries/BrainCommands.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  brainSettings,
  criterion,
  detailOf,
  goalOf,
  launchModelOf,
  launchPermissionsOf,
  NO_BUDGET,
  NO_GOAL,
  NO_STEPS,
  RECEIPT,
  NOT_ANSWERED,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
  handLine,
  handThread,
  machinesView,
  ON_MAC,
} from "./Fixtures.ts";

const itemAt = (
  offset: number,
  role: TranscriptItem["role"],
  content: string
): TranscriptItem => ({
  offset,
  entryId: offset + 500,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const windowed: TranscriptState = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 40,
      activeEntries: 42,
      items: [
        itemAt(40, "user", "Plan the raised beds"),
        itemAt(41, "assistant", "Three beds along the south fence."),
      ],
    },
  }
);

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

const TRANSCRIPT_LIST = ObserveList({ id: "transcript-thread-garden" });

const rows = Locator.attr("data-slot", "transcript-row");
const liveRow = Locator.attr("data-slot", "live-row");
const button = (name: string) => HtmlLocator.role("button", { name });

describe("the thread transcript", () => {
  it.effect(
    "shows the newest window, folds a live delta and loads earlier entries",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", windowed)
          .expectMount(TRANSCRIPT_LIST)
          .expect(HtmlLocator.role("heading", { name: "Garden planner" }))
          .toExist()
          .expect(Locator.attr("data-role", "user"))
          .toHaveText("Plan the raised beds")
          .expect(Locator.attr("data-role", "assistant"))
          .toHaveText("Three beds along the south fence.")
          .expect(liveRow)
          .toBeAbsent();

        assert.strictEqual(s.all(rows).length, 2);

        s.loaded(
          "transcript",
          applyEvent(windowed, {
            _tag: "Live",
            delta: { _tag: "TextDelta", text: "Tomatoes go in the" },
          })
        )
          .expect(liveRow)
          .toHaveText("Tomatoes go in the")
          .click(button("Load earlier"))
          .expectExact(LoadEarlierTranscript);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.resolve(LoadEarlierTranscript, "loaded")
          .loaded(
            "transcript",
            applyEvent(windowed, {
              _tag: "Snapshot",
              window: {
                entriesOffset: 0,
                activeEntries: 42,
                items: [itemAt(0, "user", "Start a garden planner")],
              },
            })
          )
          .expect(button("Load earlier"))
          .toBeAbsent();
      })
  );

  it.effect("puts a pending user approval in the transcript", () =>
    Effect.gen(function* () {
      const gate = approvalLine(
        "approval-gate",
        approvalOf({
          _tag: "tool_gate",
          toolName: "bash",
          summary: "Run the test suite",
        })
      );
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord(), { approvals: [gate] }))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", windowed)
        .expectMount(TRANSCRIPT_LIST)
        .childEmit(
          ApprovalCardNoDeps,
          gate.approvalId,
          ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
        );
    })
  );

  it.effect("shows an archived project thread as read only", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord({ archived: true })))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", windowed)
        .expectMount(TRANSCRIPT_LIST)
        .expect(button("Refresh thread"))
        .toBeAbsent();

      const bar = yield* HtmlScene.make(ReadOnlyBarNoDeps, {
        threadId: THREAD,
      });

      bar
        .loaded("detail", detailOf(threadRecord({ archived: true })))
        .expect(Locator.attr("data-slot", "read-only-bar"))
        .toHaveText("This earlier project thread is read only.");
    })
  );

  it.effect(
    "refreshes a project thread that names no model onto the resolved model",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord({ model: Option.none() })))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", windowed)
          .expectMount(TRANSCRIPT_LIST)
          .childEmit(
            KitMenu,
            "thread-menu",
            MenuEvents.Picked({ value: HeaderAction.refresh })
          )
          .loaded("settings", viewOf(brainSettings()))
          .click(button("Refresh"))
          .resolve(MintId, "thread-fresh")
          .expectExact(CairnUi.RefreshProjectThread);

        assert.deepStrictEqual(
          launchModelOf(s.pending[0]?.command.args),
          Option.some(SONNET)
        );

        s.resolve(CairnUi.RefreshProjectThread, RECEIPT).emitted(
          ThreadViewEvents.Replaced({
            threadId: ThreadId.make("thread-fresh"),
          })
        );
      })
  );

  it.effect(
    "refreshes a project thread onto its mode without the tools allowed for the old thread",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded(
          "detail",
          detailOf(
            threadRecord({
              permissions: {
                mode: "approval-required",
                allow: [ToolName.make("bash")],
              },
            })
          )
        )
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", windowed)
          .expectMount(TRANSCRIPT_LIST)
          .childEmit(
            KitMenu,
            "thread-menu",
            MenuEvents.Picked({ value: HeaderAction.refresh })
          )
          .loaded("settings", viewOf(brainSettings()))
          .click(button("Refresh"))
          .resolve(MintId, "thread-fresh")
          .expectExact(CairnUi.RefreshProjectThread);

        assert.deepStrictEqual(
          launchPermissionsOf(s.pending[0]?.command.args),
          { mode: "approval-required", allow: [] }
        );

        s.resolve(CairnUi.RefreshProjectThread, RECEIPT).emitted(
          ThreadViewEvents.Replaced({
            threadId: ThreadId.make("thread-fresh"),
          })
        );
      })
  );

  it.effect("says why a thread's last run failed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded(
        "detail",
        detailOf(
          threadRecord({
            run: {
              activity: "failed",
              runId: Option.none(),
              errorClass: Option.some("provider_error"),
              errorDetail: Option.none(),
              startedAt: Option.none(),
              endedAt: Option.none(),
            },
          })
        )
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "This thread's last run failed. The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy."
        );
    })
  );

  it.effect("shows a hand's own words for a lost run, and no Continue", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded(
        "detail",
        detailOf(
          threadRecord({
            workspace: {
              _tag: "HandFolder",
              hand: HandName.make("mac"),
              folder: HandPath.make("/Users/me/beds"),
            },
            run: {
              activity: "failed",
              runId: Option.none(),
              errorClass: Option.some("unknown"),
              errorDetail: Option.some(
                DisplayText.make("Outcome unknown. mac has no record of it.")
              ),
              startedAt: Option.none(),
              endedAt: Option.none(),
            },
          })
        )
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText("Outcome unknown. mac has no record of it.")
        .expect(button("Continue"))
        .toBeAbsent();
    })
  );

  it.effect("opens the details from the machine a thread runs on", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord({ workspace: ON_MAC })))
        .loaded("machines", machinesView({ hands: [handLine()] }))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", windowed)
        .expectMount(TRANSCRIPT_LIST)
        .expect(Locator.attr("data-slot", "place-chip"))
        .toHaveText(/On Potting shed Mac/u)
        .click(Locator.attr("data-slot", "place-chip"))
        .expectExact(RequestPanel);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        threadId: THREAD,
        request: PanelRequest.Toggle({ tab: PanelTab.Details() }),
      });

      s.resolve(RequestPanel, Component.noop);
    })
  );

  it.effect("opens the side panel from the header", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", windowed)
        .expectMount(TRANSCRIPT_LIST)
        .click(button("Open side panel"))
        .expectExact(RequestPanel);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        threadId: THREAD,
        request: PanelRequest.ToggleVisibility(),
      });

      s.resolve(RequestPanel, Component.noop)
        .childEmit(
          SidePanelNoDeps,
          THREAD,
          SidePanelEvents.Changed({
            panel: "work",
            maximised: false,
            open: true,
            terminal: false,
          })
        )
        .emitted(ThreadViewEvents.ToggledPanel({ panel: "work" }))
        .expect(button("Open side panel"))
        .toBeAbsent();
    })
  );
});

describe("approval cards", () => {
  it.effect("allows a tool for the rest of the thread", () =>
    Effect.gen(function* () {
      const gate = approvalLine(
        "approval-gate",
        approvalOf({
          _tag: "tool_gate",
          toolName: "bash",
          summary: "Run the test suite",
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: gate.approvalId,
        approval: gate.approval,
      });

      s.expect(HtmlLocator.role("group", { name: "Allow a tool?" }))
        .toExist()
        .type(
          HtmlLocator.role("textbox", { name: "Note (optional)" }),
          "fine here"
        )
        .click(button("Allow for this thread"))
        .expectExact(CairnUi.AnswerToolApproval);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          approvalId: gate.approvalId,
          threadId: THREAD,
          decision: "accept_for_thread",
          note: Option.some("fine here"),
          decider: Option.none(),
        },
      });

      s.resolve(CairnUi.AnswerToolApproval, RECEIPT).emitted(
        ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
      );
    })
  );

  it.effect("shows a hand's command and offers no answer past it", () =>
    Effect.gen(function* () {
      const gate = approvalLine(
        "approval-hand",
        approvalOf({
          _tag: "tool_gate",
          toolName: HAND_COMMAND_TOOL,
          summary: "make dig\n\nmake water\n\nOn mac, in /Users/me/beds.",
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: gate.approvalId,
        approval: gate.approval,
      });

      s.loaded(
        "machines",
        machinesView({ hands: [handLine()], threads: [handThread()] })
      )
        .expect(
          HtmlLocator.role("group", {
            name: "Potting shed Mac wants to run a command",
          })
        )
        .toExist()
        .expect(Locator.attr("data-slot", "gated-place"))
        .toHaveText("On Potting shed Mac · /Users/me/beds")
        .expect(HtmlLocator.role("textbox"))
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "gated-work"))
        .toHaveText("make dig make water")
        .expect(button("Allow for this thread"))
        .toBeAbsent()
        .expect(button("Always allow"))
        .toBeAbsent()
        .click(button("Allow once"))
        .expectExact(CairnUi.AnswerToolApproval);

      s.resolve(CairnUi.AnswerToolApproval, RECEIPT).emitted(
        ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
      );
    })
  );

  it.effect("shows where a hand's edit goes apart from the change itself", () =>
    Effect.gen(function* () {
      const gate = approvalLine(
        "approval-hand-edit",
        approvalOf({
          _tag: "tool_gate",
          toolName: HAND_EDIT_TOOL,
          summary:
            "Moves a.txt to /Users/me/b.txt\n\nupdate a.txt\n+one\n\n+two\n\nOn mac, in /Users/me/beds.",
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: gate.approvalId,
        approval: gate.approval,
      });

      s.loaded("machines", machinesView({ threads: [handThread()] }))
        .expect(
          HtmlLocator.role("group", { name: "mac wants to change files" })
        )
        .toExist()
        .expect(Locator.attr("data-slot", "gated-facts"))
        .toHaveText("Moves a.txt to /Users/me/b.txt")
        .expect(Locator.attr("data-slot", "gated-work"))
        .toHaveText("update a.txt +one +two");
    })
  );

  it.effect(
    "names the thread's machine and shows where the hand says it runs",
    () =>
      Effect.gen(function* () {
        const gate = approvalLine(
          "approval-hand-sly",
          approvalOf({
            _tag: "tool_gate",
            toolName: HAND_COMMAND_TOOL,
            summary:
              "make dig\n\nOn Laptop (prod), in /safe (mac), in /Users/me/real.",
          })
        );
        const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
          threadId: THREAD,
          approvalId: gate.approvalId,
          approval: gate.approval,
        });

        s.expect(
          HtmlLocator.role("group", {
            name: "Another machine wants to run a command",
          })
        )
          .toExist()
          .expect(Locator.attr("data-slot", "gated-place"))
          .toHaveText("On Laptop (prod), in /safe (mac), in /Users/me/real.")
          .loaded(
            "machines",
            machinesView({
              hands: [handLine({ title: "Laptop (prod), in /safe" })],
              threads: [handThread()],
            })
          )
          .expect(
            HtmlLocator.role("group", {
              name: "Laptop (prod), in /safe wants to run a command",
            })
          )
          .toExist()
          .expect(Locator.attr("data-slot", "gated-place"))
          .toHaveText(/^On Laptop \(prod\), in \/safe · \/Users\/me\/beds/u)
          .expect(Locator.attr("data-slot", "gated-working-directory"))
          .toHaveText("Working directory: /Users/me/real")
          .expect(Locator.attr("data-slot", "gated-asked-place"))
          .toBeAbsent();
      })
  );

  it.effect(
    "keeps a place line it cannot read in sight under the machine",
    () =>
      Effect.gen(function* () {
        const gate = approvalLine(
          "approval-hand-unread",
          approvalOf({
            _tag: "tool_gate",
            toolName: HAND_COMMAND_TOOL,
            summary: "make dig\n\nOn Potting shed Mac (mac), in .",
          })
        );
        const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
          threadId: THREAD,
          approvalId: gate.approvalId,
          approval: gate.approval,
        });

        s.loaded(
          "machines",
          machinesView({ hands: [handLine()], threads: [handThread()] })
        )
          .expect(Locator.attr("data-slot", "gated-asked-place"))
          .toHaveText("On Potting shed Mac (mac), in .")
          .expect(Locator.attr("data-slot", "gated-working-directory"))
          .toBeAbsent();
      })
  );

  it("offers no changes panel for a thread on a hand", () => {
    const onHand = threadRecord({
      workspace: {
        _tag: "HandFolder",
        hand: HandName.make("mac"),
        folder: HandPath.make("/Users/me/beds"),
      },
    });

    assert.isTrue(showsChanges(Option.some(threadRecord())));
    assert.isFalse(showsChanges(Option.some(onHand)));
  });

  const launch = approvalLine(
    "approval-launch",
    approvalOf({
      _tag: "workflow_launch",
      workflowId: WorkflowId.make("workflow-beds"),
      scriptHash: ScriptHash.make("sha-beds"),
      nodeCount: 3,
      budget: NO_BUDGET,
      plan: Option.none(),
    })
  );
  const launchProps = {
    threadId: THREAD,
    approvalId: launch.approvalId,
    approval: launch.approval,
  };

  it.effect("launches a workflow as proposed with Go", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, launchProps);

      s.click(button("Go")).expectExact(CairnUi.AnswerWorkflowLaunch);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          approvalId: launch.approvalId,
          workflowId: WorkflowId.make("workflow-beds"),
          decision: "go",
          note: Option.none(),
          budget: Option.none(),
          decider: Option.none(),
        },
      });

      s.resolve(CairnUi.AnswerWorkflowLaunch, RECEIPT).emitted(
        ApprovalCardEvents.Answered({ approvalId: launch.approvalId })
      );
    })
  );

  it.effect("runs a workflow on one node first with a budget override", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, launchProps);

      s.type(
        HtmlLocator.role("textbox", { name: "Budget override ($)" }),
        "12.50"
      )
        .click(button("Run on 1 first"))
        .expectExact(CairnUi.AnswerWorkflowLaunch);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          approvalId: launch.approvalId,
          workflowId: WorkflowId.make("workflow-beds"),
          decision: "run_on_one",
          note: Option.none(),
          budget: Option.some({
            ...NO_BUDGET,
            maxListMicros: Option.some(12_500_000),
          }),
          decider: Option.none(),
        },
      });

      s.fail(CairnUi.AnswerWorkflowLaunch, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
    })
  );

  it.effect("refuses a budget it cannot read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, launchProps);

      s.type(
        HtmlLocator.role("textbox", { name: "Budget override ($)" }),
        "lots"
      )
        .click(button("Go"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Write the budget in dollars, such as 12.50.");

      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect("refuses a subagent brief's budget it cannot read", () =>
    Effect.gen(function* () {
      const brief = approvalLine(
        "approval-brief",
        approvalOf({
          _tag: "subagent_brief",
          title: "Water the beds",
          task: "Check the soil and water the dry beds",
          model: Option.none(),
          mode: "approval-required",
          budget: NO_BUDGET,
          workspace: {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          },
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: brief.approvalId,
        approval: brief.approval,
      });

      s.type(
        HtmlLocator.role("textbox", { name: "Budget override ($)" }),
        "lots"
      )
        .click(button("Go"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Write the budget in dollars, such as 12.50.");

      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect("sends a workflow back only with a note", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, launchProps);

      s.expect(button("Send back"))
        .toHaveAttributes({ "aria-disabled": "true" })
        .type(HtmlLocator.role("textbox", { name: "Note" }), "Fewer nodes")
        .expect(button("Send back"))
        .toHaveAttributes({ "aria-disabled": false });
    })
  );
});

describe("the work panel", () => {
  const working = threadRecord({
    run: {
      activity: "working",
      runId: Option.none(),
      errorClass: Option.none(),
      errorDetail: Option.none(),
      startedAt: Option.none(),
      endedAt: Option.none(),
    },
  });

  it.effect("asks before stopping a working thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded("detail", detailOf(working))
        .click(button("Stop this thread"))
        .expect(HtmlLocator.role("group", { name: "Stop this thread?" }))
        .toExist()
        .click(button("Keep going"))
        .expect(HtmlLocator.role("group", { name: "Stop this thread?" }))
        .toBeAbsent();

      assert.deepStrictEqual(s.pending, []);

      s.click(button("Stop this thread"))
        .click(button("Stop now"))
        .expectExact(CairnUi.RequestStop);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD, subagents: "stop" },
      });

      s.resolve(CairnUi.RequestStop, RECEIPT)
        .expect(button("Stop this thread"))
        .toExist();
    })
  );

  it.effect("offers no stop once a stop was requested", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded("detail", detailOf({ ...working, stopRequested: true }))
        .expect(button("Stop this thread"))
        .toBeAbsent()
        .expect(Locator.text("No workflows."))
        .toExist();
    })
  );
});

describe("work panel and transcript labels", () => {
  it("names a thread's parent by its relation", () => {
    assert.deepStrictEqual(
      [
        parentLabel("subagent"),
        parentLabel("workflow_node"),
        parentLabel("judge"),
      ],
      [
        "The thread that started this subagent",
        "The thread that runs this workflow",
        "The thread this judge checks",
      ]
    );
  });

  it("revises a live row when tool output grows in place", () => {
    assert.notStrictEqual(
      toolOutputRevision({ call: "ab" }),
      toolOutputRevision({ call: "abc" })
    );
    assert.strictEqual(toolOutputRevision({}), "0:0");
  });
});

describe("the goal panel", () => {
  const criteria = [
    criterion(
      "criterion-tests",
      "The tests pass",
      {
        _tag: "command",
        argv: ["pnpm", "test"],
        expectExit: 0,
        timeoutSec: 600,
      },
      "met"
    ),
    criterion("criterion-look", "The planner looks right on a phone", {
      _tag: "user",
    }),
  ];

  it.effect("offers Met and Not met only on criteria the user judges", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

      s.loaded("goal", goalOf(criteria))
        .expect(Locator.attr("data-slot", "goal-tally"))
        .toHaveText("1 of 2 met")
        .expect(HtmlLocator.role("group", { name: "Judge: The tests pass" }))
        .toBeAbsent()
        .expect(
          HtmlLocator.role("group", {
            name: "Judge: The planner looks right on a phone",
          })
        )
        .toExist();

      assert.strictEqual(s.all(button("Met")).length, 1);

      s.click(button("Met")).expectExact(CairnUi.MarkUserCriterion);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          criterionId: CriterionId.make("criterion-look"),
          ok: true,
          note: Option.none(),
        },
      });

      s.resolve(CairnUi.MarkUserCriterion, RECEIPT);
    })
  );

  it.effect("says when a thread has no goal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalPanelNoDeps, { threadId: THREAD });

      s.loaded("goal", NO_GOAL)
        .expect(Locator.text("This thread has no goal yet."))
        .toExist();
    })
  );
});
