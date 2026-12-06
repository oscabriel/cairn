// The work panel (plan 6E): what it reads from the shell and the thread's documents, what it draws
// for a parent and for a subagent (lineage with Stop, "Previous" folded and paged, steps, workflows),
// what its controls send, and the shell update's side of it (Stop asked once, Stopping cleared once
// the child rests or the stop answers, a failed Stop said, a new thread starting at the first page).

import {
  asking,
  EARLIER,
  NOW,
  rowId,
  shellRow,
} from "@cairn/client-logic/ShellRowTestKit";
import { ConversationId, EntryId, RunId, ThreadId } from "@cairn/protocol/Ids";
import type { ShellSnapshot, ThreadShell } from "@cairn/protocol/Shell";
import { CHILD_DOCUMENT } from "@cairn/protocol/Subagents";
import type { Entry } from "@cairn/protocol/Thread";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option, Predicate } from "effect";
import type { Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import {
  Collapsible,
  CollapsibleEvents,
  Dialog,
  DialogEvents,
} from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { AppRoute } from "../Route.ts";
import { Message } from "./Message.ts";
import type { WorkState } from "./Model.ts";
import { initial, initialWork } from "./Model.ts";
import { containing, runDrawn, WORDS } from "./ShellTestKit.ts";
import type { DrawnScene } from "./ShellTestKit.ts";
import { inform, update } from "./Update.ts";
import type { WorkInputs } from "./Work.ts";
import {
  WORK_PANEL_ID,
  workInputsOf,
  workToggleText,
  workToggleView,
} from "./Work.ts";
import { workPanelView } from "./WorkPanel.ts";

const PARENT = 1;

const created = (minute: number): Partial<ThreadShell> => ({
  createdAt: DateTime.makeUnsafe(
    `2026-10-29T10:${String(minute).padStart(2, "0")}:00.000Z`
  ),
});

const working: Partial<ThreadShell> = {
  activity: "running",
  activeRunId: Option.some(RunId.make(1)),
  latestRunStartedAt: Option.some(EARLIER),
};

const answered: Partial<ThreadShell> = {
  latestRunStartedAt: Option.some(EARLIER),
  latestRunCompletedAt: Option.some(NOW),
  latestVisibleMessage: Option.some({
    entryId: EntryId.make(4),
    role: "assistant",
    text: "There are 3 files.",
    at: NOW,
  }),
};

const childOf = (
  n: number,
  title: string,
  overrides: Partial<ThreadShell> = {},
  parent = PARENT
): ThreadShell =>
  shellRow(n, {
    title,
    lineage: Option.some({
      parentThreadId: rowId(parent),
      relationshipToParent: "subagent",
      rootThreadId: rowId(PARENT),
    }),
    ...created(n),
    ...overrides,
  });

const shellOf = (threads: ReadonlyArray<ThreadShell>): ShellSnapshot => ({
  snapshotSequence: 1,
  projects: [],
  threads,
});

/** The work panel's inputs for `open`, read the way the layout reads them. */
const inputsOf = (
  open: number,
  threads: ReadonlyArray<ThreadShell>,
  docs: Readonly<Record<string, Schema.Json>> = {},
  entries: ReadonlyArray<Entry> = []
): Option.Option<WorkInputs> =>
  workInputsOf({
    route: AppRoute.Thread({ params: { threadId: rowId(open) } }),
    shell: Option.some(shellOf(threads)),
    thread: Option.some({ threadId: rowId(open), docs, entries }),
  });

/** A committed transcript entry carrying one model message. */
const modelEntry = (id: number, model: Schema.Json): Entry => ({
  id: EntryId.make(id),
  conversationId: ConversationId.make(1),
  kind: "pi.message",
  model: [model],
});

const FAMILY = [
  shellRow(PARENT, { title: "Plan the port" }),
  childOf(2, "Count the files", working),
  childOf(3, "Read the README", { ...asking("apr_3"), ...working }),
  childOf(4, "List the docs", answered),
];

/** What a sent Message reads as in the list: its tag, and the child or group it names. */
const describeSent = (message: Message): string => {
  if (Predicate.isTagged(message, "ClickedStopChild")) {
    return `Stop:${message.threadId.slice(-4)}`;
  }

  if (Predicate.isTagged(message, "ClickedStopWorkflow")) {
    return `StopWorkflow:${message.workflowId}${Option.match(message.nodeId, {
      onNone: () => "",
      onSome: (node) => `/${node}`,
    })}`;
  }

  if (Predicate.isTagged(message, "ClickedMoreChildren")) {
    return `More:${message.group}`;
  }

  return message._tag;
};

/** Runs `steps` over the header's button and the panel, drawn from `inputs` with the panel `work`. */
const runWork = (
  inputs: Option.Option<WorkInputs>,
  work: Partial<WorkState>,
  steps: (scene: DrawnScene) => void,
  isWide = true
) => {
  const state: WorkState = { ...initialWork, isOpen: true, ...work };

  runDrawn(
    (h) => [
      workToggleView(h, state, { inputs, isWide }),
      workPanelView(h, state, { inputs, isWide }),
    ],
    steps,
    describeSent
  );
};

const child = (n: number) =>
  Locator.and(
    Locator.testId("work-child"),
    Locator.attr("data-thread-id", rowId(n))
  );

describe("what the work panel reads", () => {
  it("shows nothing off a thread, or for a thread with no tree", () => {
    assert.isTrue(
      Option.isNone(
        workInputsOf({
          route: AppRoute.Hero(),
          shell: Option.some(shellOf(FAMILY)),
          thread: Option.none(),
        })
      )
    );
    assert.isTrue(Option.isNone(inputsOf(9, [shellRow(9)])));
  });

  it("keeps one inputs object while the shell and documents are the same", () => {
    const shell = Option.some(shellOf(FAMILY));

    const read = () =>
      workInputsOf({
        route: AppRoute.Thread({ params: { threadId: rowId(PARENT) } }),
        shell,
        thread: Option.none(),
      });

    assert.strictEqual(read(), read());
  });

  it("counts a parent's children and a subagent's steps for the header", () => {
    assert.strictEqual(
      Option.map(inputsOf(PARENT, FAMILY), workToggleText).pipe(
        Option.getOrThrow
      ),
      "3 subagents"
    );
    assert.strictEqual(
      Option.map(inputsOf(4, FAMILY), workToggleText).pipe(Option.getOrThrow),
      "4/4 steps"
    );
    assert.strictEqual(
      Option.map(inputsOf(2, FAMILY), workToggleText).pipe(Option.getOrThrow),
      "2/4 steps"
    );
  });

  it("reads a resting child's ending from the open thread's registry", () => {
    const stopped = Option.getOrThrow(
      inputsOf(PARENT, FAMILY, {
        "cairn.subagents": {
          items: {
            k: {
              threadId: rowId(4),
              conversationId: 4,
              anchorTaskId: 7,
              briefApprovalId: "brief-4",
              description: "Count the files",
              dispatch: {
                spec: null,
                resolved: {
                  spec: "faux/scripted",
                  model: { provider: "faux", modelId: "scripted" },
                  thinkingLevel: null,
                  priced: false,
                },
                previewed: null,
                dispatchedAt: 1,
              },
              isolation: "shared",
              worktree: null,
              status: "settled",
              wake: "answer",
              settlements: [
                {
                  seq: 1,
                  outcome: "stopped",
                  answerEntry: null,
                  reportedAt: 2,
                  inputs: [],
                },
              ],
              runs: [],
              delivered: 1,
              questions: {},
              inputs: {},
            },
          },
        },
      })
    );

    assert.deepStrictEqual(
      stopped.lineage.previous.map(({ status }) => status),
      ["stopped"]
    );
  });
});

describe("the work panel on a parent", () => {
  const inputs = inputsOf(PARENT, FAMILY);

  it("lists live children first with Stop, and folds the resting ones", () => {
    runWork(inputs, {}, (scene) => {
      scene
        .expect(Locator.testId("work-toggle"))
        .toHaveText(containing("3 subagents"))
        .expect(Locator.testId("work-toggle"))
        .toHaveAttribute("aria-expanded", "true")
        .expect(child(3))
        .toHaveAttribute("data-state", "input")
        .expect(child(3))
        .toHaveText(containing("Input"))
        .expect(child(2))
        .toHaveAttribute("data-state", "working")
        .expect(child(2))
        .toHaveText(containing("Working"))
        .expect(
          Locator.inside(
            Locator.testId("work-children"),
            Locator.and(
              Locator.tag("a"),
              Locator.attr("href", `/t/${rowId(2)}`)
            )
          )
        )
        .toExist()
        .expect(child(4))
        .toBeAbsent()
        .expect(Locator.testId("work-previous-toggle"))
        .toHaveText(containing("Previous (1)"))
        .click(HtmlLocator.role("button", { name: "Stop Count the files" }))
        .expect(Locator.testId("work-previous-toggle"))
        .toHaveAttribute("aria-expanded", "false")
        .childEmit(
          Collapsible,
          "work-previous",
          CollapsibleEvents.Toggled({ open: true, reason: "trigger-press" })
        )
        .expect(WORDS)
        .toHaveText(`Stop:${rowId(2).slice(-4)},ClickedPreviousChildren`);

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("shows the previous group open, with no Stop on a resting child", () => {
    runWork(inputs, { isPreviousOpen: true }, (scene) => {
      scene
        .expect(child(4))
        .toHaveAttribute("data-state", "done")
        .expect(child(4))
        .toHaveText(containing("Done"))
        .expect(HtmlLocator.role("button", { name: "Stop List the docs" }))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("says Stop in words with the composer's Stop glyph, and Stop? once pressed (U-3)", () => {
    const stop = Locator.inside(child(2), Locator.testId("work-child-stop"));

    runWork(inputs, {}, (scene) => {
      scene
        .expect(stop)
        .toHaveText("Stop")
        .expect(Locator.inside(stop, Locator.attr("data-glyph", "stop")))
        .toExist()
        .expect(stop)
        .toHaveAttribute("data-armed", false);

      assert.lengthOf(scene.pending, 0);
    });

    runWork(inputs, { armedStop: Option.some(rowId(2)) }, (scene) => {
      scene
        .expect(stop)
        .toHaveText("Stop?")
        .expect(stop)
        .toHaveAttribute("data-armed", "true")
        .expect(
          HtmlLocator.role("button", {
            name: "Stop Count the files? Press again to stop it",
          })
        )
        .toExist()
        // Only the pressed row asks.
        .expect(HtmlLocator.role("button", { name: "Stop Read the README" }))
        .toHaveText("Stop");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("says Stopping in place of Stop once asked", () => {
    runWork(inputs, { stopping: [rowId(2)] }, (scene) => {
      scene
        .expect(child(2))
        .toHaveText(containing("Stopping"))
        .expect(child(2))
        .toHaveAttribute("data-stopping", "true")
        .expect(HtmlLocator.role("button", { name: "Stop Count the files" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Stop Read the README" }))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("offers no Stop on a child a stop cannot end", () => {
    const held = [
      shellRow(PARENT),
      childOf(2, "Wait on its own child", {
        ...working,
        activity: "waiting",
        activeRunId: Option.none(),
      }),
      childOf(3, "Hit the usage limit", {
        latestRunStartedAt: Option.some(EARLIER),
        activity: "failed",
        lastErrorClass: Option.some("usage_limit"),
        lastError: Option.some("Usage limit reached."),
      }),
      childOf(4, "Count the files", working),
    ];

    runWork(inputsOf(PARENT, held), {}, (scene) => {
      scene
        .expect(child(2))
        .toHaveAttribute("data-state", "waiting")
        .expect(child(3))
        .toHaveAttribute("data-state", "limited")
        .expect(
          HtmlLocator.role("button", { name: "Stop Wait on its own child" })
        )
        .toBeAbsent()
        .expect(
          HtmlLocator.role("button", { name: "Stop Hit the usage limit" })
        )
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Stop Count the files" }))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("shows six live children, then twelve more per Show more", () => {
    const many = [
      shellRow(PARENT),
      ...Array.from({ length: 8 }, (_, index) =>
        childOf(10 + index, `Child ${String(index)}`, working)
      ),
    ];

    runWork(inputsOf(PARENT, many), {}, (scene) => {
      scene
        .expect(Locator.testId("work-child"))
        .toHaveCount(6)
        .expect(Locator.testId("work-children-more"))
        .toHaveText("Show 2 more")
        .click(Locator.testId("work-children-more"))
        .expect(WORDS)
        .toHaveText("More:active");

      assert.lengthOf(scene.pending, 0);
    });

    runWork(inputsOf(PARENT, many), { shownActive: 18 }, (scene) => {
      scene
        .expect(Locator.testId("work-child"))
        .toHaveCount(8)
        .expect(Locator.testId("work-children-more"))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws nothing while closed but the header's button", () => {
    runWork(inputs, { isOpen: false }, (scene) => {
      scene
        .expect(Locator.testId("work-panel"))
        .toBeAbsent()
        .expect(Locator.testId("work-toggle"))
        .toHaveAttribute("aria-expanded", "false")
        .click(Locator.testId("work-toggle"))
        .expect(WORDS)
        .toHaveText("ClickedWork");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("is a column beside the chat from lg, not modal, closed from its button", () => {
    runWork(inputs, {}, (scene) => {
      scene
        .expect(HtmlLocator.role("complementary", { name: "Work" }))
        .toExist()
        .expect(Locator.testId("work-scrim"))
        .toBeAbsent()
        .click(Locator.testId("work-close"))
        .expect(WORDS)
        .toHaveText("ClickedCloseWork");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("is a modal sheet under lg, closed from its button and its scrim (U-12)", () => {
    runWork(
      inputs,
      {},
      (scene) => {
        scene
          .expect(
            Locator.and(Locator.tag("div"), Locator.attr("id", WORK_PANEL_ID))
          )
          .toHaveAttributes({ role: "dialog", "aria-modal": "true" })
          .expect(HtmlLocator.role("heading", { name: "Work" }))
          .toExist()
          .expect(Locator.testId("work-close"))
          .toExist()
          .expect(Locator.testId("work-scrim"))
          .toExist()
          .childEmit(
            Dialog,
            WORK_PANEL_ID,
            DialogEvents.RequestedClose({ reason: "close-press" })
          )
          .childEmit(
            Dialog,
            WORK_PANEL_ID,
            DialogEvents.RequestedClose({ reason: "outside-press" })
          )
          .expect(WORDS)
          .toHaveText("ClickedCloseWork,ClickedCloseWork");

        assert.lengthOf(scene.pending, 0);
      },
      false
    );
  });
});

/** A child's `cairn.child` with no report and `check`. */
const childDoc = (check: Schema.Json | undefined) => ({
  [CHILD_DOCUMENT]:
    check === undefined ? { report: null } : { report: null, check },
});

describe("the work panel on a subagent", () => {
  const grandchild = childOf(5, "Check one file", working, 2);

  it("leads with its steps, then the way up and its own children", () => {
    runWork(inputsOf(2, [...FAMILY, grandchild]), {}, (scene) => {
      scene
        .expect(Locator.testId("work-toggle"))
        .toHaveText(containing("2/4 steps"))
        .expect(Locator.attr("data-slot", "work-steps-count"))
        .toHaveText("2 of 4")
        .expect(
          Locator.and(
            Locator.testId("work-step"),
            Locator.attr("data-step", "go")
          )
        )
        .toHaveAttribute("data-step-state", "done")
        .expect(
          Locator.and(
            Locator.testId("work-step"),
            Locator.attr("data-step", "working")
          )
        )
        .toHaveAttribute("data-step-state", "now")
        .expect(
          Locator.and(
            Locator.testId("work-step"),
            Locator.attr("data-step", "reported")
          )
        )
        .toHaveAttribute("data-step-state", "todo")
        .expect(Locator.testId("work-ancestor"))
        .toHaveText(containing("Plan the port"))
        .expect(
          Locator.inside(
            Locator.testId("work-ancestor"),
            Locator.and(
              Locator.tag("a"),
              Locator.attr("href", `/t/${rowId(PARENT)}`)
            )
          )
        )
        .toExist()
        .expect(child(5))
        .toHaveAttribute("data-state", "working");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("reads a child stopped after a tool step as stopped, not done", () => {
    const stopped = childOf(6, "Read the README", {
      latestRunStartedAt: Option.some(EARLIER),
      latestRunCompletedAt: Option.some(NOW),
      latestVisibleMessage: Option.some({
        entryId: EntryId.make(3),
        role: "assistant",
        text: "Let me read it.",
        at: NOW,
      }),
    });

    runWork(
      inputsOf(6, [shellRow(PARENT), stopped], {}, [
        modelEntry(2, { role: "user", content: "Read it.", timestamp: 2 }),
        modelEntry(3, {
          role: "assistant",
          content: [],
          stopReason: "toolUse",
          timestamp: 3,
        }),
      ]),
      {},
      (scene) => {
        scene
          .expect(Locator.testId("work-toggle"))
          .toHaveText(containing("2/4 steps"))
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "working")
            )
          )
          .toHaveAttribute("data-step-state", "stopped")
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "reported")
            )
          )
          .toHaveAttribute("data-step-state", "todo");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("marks a failed child's work failed", () => {
    const failed = childOf(6, "Read the README", {
      latestRunStartedAt: Option.some(EARLIER),
      activity: "failed",
      lastError: Option.some("The model could not read the README."),
    });

    runWork(inputsOf(6, [shellRow(PARENT), failed]), {}, (scene) => {
      scene
        .expect(Locator.testId("work-toggle"))
        .toHaveText(containing("2/4 steps"))
        .expect(
          Locator.and(
            Locator.testId("work-step"),
            Locator.attr("data-step", "working")
          )
        )
        .toHaveAttribute("data-step-state", "failed");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("adds the outside judge's check of a brief's done_when command (ADR 0055)", () => {
    const done = childOf(6, "Fix the parser", answered);

    const ran = {
      argv: ["pnpm", "test"],
      expectExit: 0,
      tail: null,
      sha: null,
      note: null,
      at: 1,
    };

    runWork(
      inputsOf(
        6,
        [shellRow(PARENT), done],
        childDoc({ ...ran, verdict: "met", exit: 0 })
      ),
      {},
      (scene) => {
        scene
          .expect(Locator.testId("work-toggle"))
          .toHaveText(containing("5/5 steps"))
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "checked")
            )
          )
          .toHaveAttribute("data-step-state", "done")
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "checked")
            )
          )
          .toHaveText(containing("Checked by an outside judge"));

        assert.lengthOf(scene.pending, 0);
      }
    );

    runWork(
      inputsOf(
        6,
        [shellRow(PARENT), done],
        childDoc({ ...ran, verdict: "notMet", exit: 1 })
      ),
      {},
      (scene) => {
        scene
          .expect(Locator.testId("work-toggle"))
          .toHaveText(containing("4/5 steps"))
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "checked")
            )
          )
          .toHaveAttribute("data-step-state", "failed")
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "checked")
            )
          )
          .toHaveText(containing("Not met by an outside judge"));

        assert.lengthOf(scene.pending, 0);
      }
    );

    // A brief that names no command has no checked step.
    runWork(
      inputsOf(6, [shellRow(PARENT), done], childDoc(undefined)),
      {},
      (scene) => {
        scene
          .expect(Locator.testId("work-toggle"))
          .toHaveText(containing("4/4 steps"))
          .expect(
            Locator.and(
              Locator.testId("work-step"),
              Locator.attr("data-step", "checked")
            )
          )
          .toBeAbsent();

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});

/** A ledger node as the brain writes it. */
const node = (index: number, overrides: { readonly state?: string } = {}) => ({
  id: `n-${String(index)}`,
  workflowId: "wf-1",
  key: null,
  label: `alpha:${String(index)}`,
  phase: "Alpha",
  index,
  requestId: `wf-wf-1-n-${String(index)}`,
  briefId: null,
  model: "faux/kit:medium",
  provider: "faux",
  modelId: "kit",
  effort: null,
  readonly: false,
  arms: "host",
  state: "running",
  stage: "submitted",
  childThreadId: null,
  conversationId: null,
  submissionId: null,
  nestedTaskId: 100 + index,
  attempt: 1,
  schemaAttempts: 0,
  receipt: null,
  result: null,
  resultSummary: null,
  refusal: null,
  held: null,
  startedAt: null,
  endedAt: null,
  error: null,
  ...overrides,
});

const LEDGER: Schema.Json = {
  items: {
    "wf-1": {
      id: "wf-1",
      name: "council",
      description: "Ask two advisors",
      phases: [
        { title: "Alpha", detail: null },
        { title: "Beta", detail: null },
      ],
      scriptHash: "hash",
      scriptRef: "script-wf-1",
      args: {},
      state: "running",
      outcome: null,
      approvalId: "launch-wf-1",
      decidedBy: { kind: "user" },
      decidedAt: 1,
      sample: null,
      budget: {
        maxListMicros: null,
        maxTokens: null,
        maxTurns: null,
        maxMinutes: null,
        planGuard: null,
        warnAt: 0.8,
      },
      estimate: null,
      codemodeTaskId: 7,
      startedAt: 2,
      endedAt: null,
      result: null,
      nodes: {
        "n-1": node(1, { state: "settled" }),
        "n-2": node(2),
      },
      log: {},
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      softAt: null,
      spentAt: null,
    },
  },
};

describe("the work panel's workflows", () => {
  it("shows each workflow's tally, phases and nodes from the ledger", () => {
    const inputs = inputsOf(9, [shellRow(9)], { "cairn.workflows": LEDGER });

    assert.strictEqual(
      Option.map(inputs, workToggleText).pipe(Option.getOrThrow),
      "1 workflow"
    );

    runWork(inputs, {}, (scene) => {
      scene
        .expect(Locator.testId("work-workflow"))
        .toHaveText(containing("council"))
        .expect(Locator.testId("work-workflow"))
        .toHaveText(containing("2 nodes · 1 working · 1 done"))
        .expect(Locator.testId("work-phase"))
        .toHaveCount(2)
        .expect(
          Locator.and(
            Locator.testId("work-phase"),
            Locator.attr("data-phase-state", "running")
          )
        )
        .toHaveText(containing("1/2"))
        .expect(
          Locator.and(
            Locator.testId("work-phase"),
            Locator.attr("data-phase-state", "pending")
          )
        )
        .toHaveText(containing("To do"))
        .expect(Locator.testId("work-node"))
        .toHaveCount(2)
        .expect(
          Locator.and(
            Locator.testId("work-node"),
            Locator.attr("data-node-id", "n-1")
          )
        )
        .toHaveText(containing("faux/kit"))
        .expect(Locator.testId("work-workflow"))
        .toHaveText(containing("Nothing spent yet"));

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("stops one live node, or the whole workflow, and shows Stopping until the stop answers", () => {
    const inputs = inputsOf(9, [shellRow(9)], { "cairn.workflows": LEDGER });

    const live = Locator.and(
      Locator.testId("work-node"),
      Locator.attr("data-node-id", "n-2")
    );

    runWork(inputs, {}, (scene) => {
      scene
        // A settled node offers no Stop; the live one does.
        .expect(Locator.testId("work-node-stop"))
        .toHaveCount(1)
        .click(HtmlLocator.role("button", { name: "Stop alpha:2" }))
        .expect(WORDS)
        .toHaveText("StopWorkflow:wf-1/n-2")
        .click(Locator.testId("work-workflow-stop"))
        .expect(WORDS)
        .toHaveText("StopWorkflow:wf-1/n-2,StopWorkflow:wf-1");

      assert.lengthOf(scene.pending, 0);
    });

    // While a stop is out, the node says so and offers no second Stop; so does the workflow.
    runWork(inputs, { stoppingWork: ["wf-1/n-2"] }, (scene) => {
      scene
        .expect(live)
        .toHaveAttribute("data-stopping", "true")
        .expect(live)
        .toHaveText(containing("Stopping"))
        .expect(Locator.testId("work-node-stop"))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });

    runWork(inputs, { stoppingWork: ["wf-1"] }, (scene) => {
      scene
        .expect(Locator.testId("work-workflow-stop"))
        .toHaveText(containing("Stopping"))
        .expect(live)
        .toHaveAttribute("data-stopping", "true");

      assert.lengthOf(scene.pending, 0);
    });

    const asked = update(
      { ...initial, work: { ...initialWork, isOpen: true } },
      Message.ClickedStopWorkflow({
        threadId: rowId(9),
        workflowId: "wf-1",
        nodeId: Option.none(),
      })
    );

    assert.deepStrictEqual(asked.model.work.stoppingWork, ["wf-1"]);
    assert.strictEqual(asked.commands?.length, 1);

    // Asked twice, one stop goes; the answer clears it, a failure says why.
    const twice = update(
      asked.model,
      Message.ClickedStopWorkflow({
        threadId: rowId(9),
        workflowId: "wf-1",
        nodeId: Option.none(),
      })
    );

    assert.lengthOf(twice.commands ?? [], 0);

    const stopped = update(
      asked.model,
      Message.StoppedWorkflow({ key: "wf-1" })
    );

    assert.deepStrictEqual(stopped.model.work.stoppingWork, []);

    const failed = update(
      asked.model,
      Message.FailedStopWorkflow({ key: "wf-1", message: "Not reached." })
    );

    assert.deepStrictEqual(failed.model.work.stoppingWork, []);
    assert.deepStrictEqual(
      failed.model.work.failure,
      Option.some("Not reached.")
    );
  });
});

describe("the shell's update for the work panel", () => {
  const onParent = {
    ...initial,
    work: { ...initialWork, isOpen: true },
  };

  /** A child's row Stop pressed twice: "Stop?", then the stop. */
  const stopTwice = (model: typeof onParent, threadId: ThreadId) =>
    update(
      update(model, Message.ClickedStopChild({ threadId })).model,
      Message.ClickedStopChild({ threadId })
    );

  it("asks Stop? on a row's first press and stops only on the second (U-3)", () => {
    const armed = update(
      onParent,
      Message.ClickedStopChild({ threadId: rowId(2) })
    );

    assert.deepStrictEqual(
      {
        commands: armed.commands?.length ?? 0,
        stopping: armed.model.work.stopping,
        armed: armed.model.work.armedStop,
      },
      { commands: 0, stopping: [], armed: Option.some<string>(rowId(2)) }
    );

    // Another row's Stop moves the question there; leaving the control lets it go.
    const moved = update(
      armed.model,
      Message.ClickedStopChild({ threadId: rowId(3) })
    );

    assert.deepStrictEqual(
      moved.model.work.armedStop,
      Option.some<string>(rowId(3))
    );
    assert.isTrue(
      Option.isNone(
        update(moved.model, Message.BlurredStop()).model.work.armedStop
      )
    );

    const stopped = update(
      armed.model,
      Message.ClickedStopChild({ threadId: rowId(2) })
    );

    assert.strictEqual(stopped.commands?.length, 1);
    assert.deepStrictEqual(stopped.model.work.stopping, [rowId(2)]);
    assert.isTrue(Option.isNone(stopped.model.work.armedStop));

    // A node's Stop asks the same way; the whole workflow's worded Stop does not.
    const nodeStop = Message.ClickedStopWorkflow({
      threadId: rowId(9),
      workflowId: "wf-1",
      nodeId: Option.some("n-2"),
    });

    const nodeArmed = update(onParent, nodeStop);

    assert.strictEqual(nodeArmed.commands?.length ?? 0, 0);
    assert.deepStrictEqual(
      nodeArmed.model.work.armedStop,
      Option.some("wf-1/n-2")
    );
    assert.strictEqual(update(nodeArmed.model, nodeStop).commands?.length, 1);
  });

  it("lets Stop? go on any other press in the panel, and after a pause, where no blur comes", () => {
    // WebKit does not focus a tapped button, so no blur ever lets the question go (U-3 review).
    const armed = update(
      onParent,
      Message.ClickedStopChild({ threadId: rowId(2) })
    ).model;

    const armedAfter = (message: Message) =>
      update(armed, message).model.work.armedStop;

    for (const message of [
      Message.ClickedPreviousChildren(),
      Message.ClickedMoreChildren({ group: "active" }),
      Message.ClickedMoreChildren({ group: "previous" }),
      Message.ClickedGoal(),
      Message.ClickedDismissWorkFailure(),
      Message.LapsedStop({ key: rowId(2) }),
    ]) {
      assert.isTrue(Option.isNone(armedAfter(message)), message._tag);
    }

    // A pause that began before another row's Stop does not let that row's question go.
    assert.deepStrictEqual(
      armedAfter(Message.LapsedStop({ key: rowId(3) })),
      Option.some<string>(rowId(2))
    );
  });

  it("asks Stop once and remembers it until the child rests", () => {
    const first = stopTwice(onParent, rowId(2));

    assert.deepStrictEqual(first.model.work.stopping, [rowId(2)]);
    assert.strictEqual(first.commands?.length, 1);

    const again = update(
      first.model,
      Message.ClickedStopChild({ threadId: rowId(2) })
    );

    assert.strictEqual(again.commands?.length ?? 0, 0);

    const contextWith = (threads: ReadonlyArray<ThreadShell>) => ({
      ...first.model.context,
      route: AppRoute.Thread({ params: { threadId: rowId(PARENT) } }),
      shell: Option.some(shellOf(threads)),
    });

    const stillRunning = inform(
      first.model,
      contextWith([shellRow(PARENT), childOf(2, "Count the files", working)])
    );

    assert.deepStrictEqual(stillRunning.model.work.stopping, [rowId(2)]);

    const rested = inform(
      stillRunning.model,
      contextWith([shellRow(PARENT), childOf(2, "Count the files", answered)])
    );

    assert.deepStrictEqual(rested.model.work.stopping, []);
  });

  it("clears Stopping once the stop answers, though the child still waits", () => {
    const waiting = childOf(2, "Count the files", {
      ...working,
      activity: "waiting",
      activeRunId: Option.none(),
    });

    const restarted = childOf(3, "Read the README", working);

    const context = {
      ...onParent.context,
      route: AppRoute.Thread({ params: { threadId: rowId(PARENT) } }),
      shell: Option.some(shellOf([shellRow(PARENT), waiting, restarted])),
    };

    const askedOne = stopTwice(inform(onParent, context).model, rowId(2)).model;

    const asked = stopTwice(askedOne, rowId(3)).model;

    assert.deepStrictEqual(asked.work.stopping, [rowId(2), rowId(3)]);

    const stoppedOne = update(
      asked,
      Message.StoppedChild({ threadId: rowId(2) })
    ).model;

    const stopped = update(
      stoppedOne,
      Message.StoppedChild({ threadId: rowId(3) })
    ).model;

    assert.deepStrictEqual(stopped.work.stopping, []);

    // A child whose queued input started a new run offers Stop again.
    runWork(
      inputsOf(PARENT, [shellRow(PARENT), waiting, restarted]),
      stopped.work,
      (scene) => {
        scene
          .expect(child(2))
          .toHaveText(containing("Waiting"))
          .expect(child(3))
          .toHaveText(containing("Working"))
          .expect(HtmlLocator.role("button", { name: "Stop Read the README" }))
          .toExist();

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("says why a Stop failed and offers it again", () => {
    const asked = stopTwice(onParent, rowId(2)).model;

    const failed = update(
      asked,
      Message.FailedStopChild({
        threadId: rowId(2),
        message: "Cairn is reconnecting. Stop again once it is back.",
      })
    ).model;

    assert.deepStrictEqual(failed.work.stopping, []);
    assert.isTrue(Option.isSome(failed.work.failure));
    assert.isTrue(
      Option.isNone(
        update(failed, Message.ClickedDismissWorkFailure()).model.work.failure
      )
    );
  });

  it("toggles, pages and starts each thread at the first page", () => {
    const closed = update(onParent, Message.ClickedWork()).model;

    assert.isFalse(closed.work.isOpen);

    const paged = update(
      update(onParent, Message.ClickedMoreChildren({ group: "active" })).model,
      Message.ClickedPreviousChildren()
    ).model;

    assert.strictEqual(paged.work.shownActive, 18);
    assert.isTrue(paged.work.isPreviousOpen);

    const moved = inform(paged, {
      ...paged.context,
      route: AppRoute.Thread({ params: { threadId: ThreadId.make(rowId(3)) } }),
    }).model;

    assert.strictEqual(moved.work.shownActive, 6);
    assert.isFalse(moved.work.isPreviousOpen);
    assert.isTrue(moved.work.isOpen);
  });
});
