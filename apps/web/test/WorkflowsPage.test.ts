import { ApprovalId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ShellSidebar,
} from "@cairn/domain/views/ShellSidebarView";
import type {
  WorkflowRunLine,
  WorkflowRuns,
} from "@cairn/domain/views/WorkflowRunsView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, parseRoute, Route } from "../src/domain/Route.ts";
import { titleOf } from "../src/features/shell/PageSignals.ts";
import {
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import { LOCAL_ZONE } from "../src/features/thread/TimeFormat.ts";
import {
  needsYouText,
  WorkflowsPageEvents,
  WorkflowsPageNoDeps,
  WorkflowsWaitingNoDeps,
} from "../src/pages/WorkflowsPage.ts";
import { BRAIN_A, PROJECT, THREAD, viewOf } from "./Fixtures.ts";

const MADRID = "Europe/Madrid";

const NOTES_THREAD = ThreadId.make("thread-notes");

const PROPOSED = WorkflowId.make("wf-proposed");

const RUNNING = WorkflowId.make("wf-running");

const FINISHED = WorkflowId.make("wf-finished");

const FAILED = WorkflowId.make("wf-failed");

const utc = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

const runLine = (fields: Partial<WorkflowRunLine>): WorkflowRunLine => ({
  workflowId: PROPOSED,
  threadId: THREAD,
  name: Title.make("Split the parser"),
  approvalId: ApprovalId.make("approval-proposed"),
  status: "proposed",
  declineReason: Option.none(),
  currentPhase: Option.none(),
  nodeCount: 0,
  doneCount: 0,
  failedCount: 0,
  liveCount: 0,
  nodeThreadIds: [],
  proposedAt: utc("2026-12-10T09:00:00Z"),
  startedAt: Option.none(),
  endedAt: Option.none(),
  awaitingGo: true,
  pendingRequests: 1,
  requestKinds: ["workflow_launch"],
  needsYou: true,
  ...fields,
});

const proposedRun = runLine({});

const runningRun = runLine({
  workflowId: RUNNING,
  threadId: NOTES_THREAD,
  name: Title.make("Review the notes"),
  status: "running",
  currentPhase: Option.some(Title.make("Review")),
  nodeCount: 4,
  doneCount: 1,
  failedCount: 0,
  liveCount: 3,
  proposedAt: utc("2026-12-10T08:00:00Z"),
  startedAt: Option.some(utc("2026-12-10T08:01:00Z")),
  awaitingGo: false,
  pendingRequests: 1,
  requestKinds: ["question"],
  needsYou: true,
});

const finishedRun = runLine({
  workflowId: FINISHED,
  name: Title.make("Rename the modules"),
  status: "finished",
  nodeCount: 3,
  doneCount: 3,
  proposedAt: utc("2026-12-09T08:00:00Z"),
  startedAt: Option.some(utc("2026-12-09T08:02:00Z")),
  endedAt: Option.some(utc("2026-12-09T08:30:00Z")),
  awaitingGo: false,
  pendingRequests: 0,
  requestKinds: [],
  needsYou: false,
});

const failedRun = runLine({
  workflowId: FAILED,
  name: Title.make("Port the tests"),
  status: "failed",
  nodeCount: 5,
  doneCount: 2,
  failedCount: 3,
  proposedAt: utc("2026-12-08T08:00:00Z"),
  startedAt: Option.some(utc("2026-12-08T08:02:00Z")),
  endedAt: Option.some(utc("2026-12-08T09:00:00Z")),
  awaitingGo: false,
  pendingRequests: 0,
  requestKinds: [],
  needsYou: false,
});

const runsView = (
  runs: ReadonlyArray<WorkflowRunLine> = [
    proposedRun,
    runningRun,
    finishedRun,
    failedRun,
  ]
) =>
  viewOf<WorkflowRuns>({
    runs,
    requests: [],
    needsYouCount: runs.filter((run) => run.needsYou).length,
  });

const sidebarState: ShellSidebar = {
  projects: [
    {
      projectId: PROJECT,
      title: "Garden",
      root: "/srv/garden",
      isScratch: false,
      projectThreadId: Option.some(THREAD),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: THREAD,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.none(),
      model: Option.none(),
      run: {
        activity: "idle",
        runId: Option.none(),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      requestedAt: utc("2026-12-01T10:00:00Z"),
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
  rows: [],
  needsYouCount: 0,
};

const sidebar = viewOf(sidebarState);

const gardenRow: ProjectRow = {
  projectId: PROJECT,
  title: Title.make("Garden"),
  isScratch: false,
  projectThread: Option.none(),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
};

const run = (workflowId: WorkflowId) => Locator.attr("data-run", workflowId);

const inRun = (workflowId: WorkflowId, slot: string) =>
  Locator.inside(run(workflowId), Locator.attr("data-slot", slot));

const chip = (name: RegExp) => HtmlLocator.role("button", { name });

const openPage = (runs = runsView()) =>
  Effect.map(HtmlScene.make(WorkflowsPageNoDeps, { timeZone: MADRID }), (s) =>
    s.loaded("runs", runs).loaded("sidebar", sidebar)
  );

describe("the workflows route", () => {
  it("lives at /b/<brain>/workflows", () => {
    const route = Route.Workflows({ brainId: BRAIN_A });

    assert.strictEqual(formatRoute(route), "/b/brain-attic/workflows");
    assert.deepStrictEqual(parseRoute("/b/brain-attic/workflows"), route);
    assert.deepStrictEqual(parseRoute("#/b/brain-attic/workflows"), route);
  });
});

describe("the workflows page", () => {
  it.effect(
    "lists each run newest first with its name, status, thread, progress, phase and times",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        assert.deepStrictEqual(
          s
            .all(Locator.attr("data-slot", "run-name"))
            .map((node) => Locator.textOf(node)),
          [
            "Split the parser",
            "Review the notes",
            "Rename the modules",
            "Port the tests",
          ]
        );

        s.expect(inRun(RUNNING, "status-badge"))
          .toHaveText("Running")
          .expect(inRun(RUNNING, "run-progress"))
          .toHaveText("1 of 4 nodes done, 3 live · Review")
          .expect(inRun(RUNNING, "run-thread"))
          .toHaveText("An archived thread")
          .expect(inRun(RUNNING, "run-times"))
          .toHaveText("Started Dec 10, 2026, 09:01")
          .expect(inRun(FINISHED, "status-badge"))
          .toHaveText("Finished")
          .expect(inRun(FINISHED, "run-progress"))
          .toHaveText("3 of 3 nodes done")
          .expect(inRun(FINISHED, "run-thread"))
          .toHaveText("Project thread · Garden")
          .expect(inRun(FINISHED, "run-times"))
          .toHaveText("Started Dec 9, 2026, 09:02, ended Dec 9, 2026, 09:30")
          .expect(inRun(FINISHED, "run-needs-you"))
          .toBeAbsent()
          .expect(inRun(FAILED, "status-badge"))
          .toHaveText("Failed")
          .expect(inRun(FAILED, "run-progress"))
          .toHaveText("2 of 5 nodes done, 3 failed");
      })
  );

  it.effect(
    "says a run is only proposed and waits for Go on its launch card, and what else waits on the user",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.expect(inRun(PROPOSED, "status-badge"))
          .toHaveText("Proposed")
          .expect(inRun(PROPOSED, "run-needs-you"))
          .toHaveText("Only proposed: it waits for your Go on its launch card.")
          .expect(inRun(PROPOSED, "run-progress"))
          .toBeAbsent()
          .expect(inRun(PROPOSED, "run-times"))
          .toHaveText("Proposed Dec 10, 2026, 10:00")
          .expect(inRun(RUNNING, "run-needs-you"))
          .toHaveText("Waiting on you: a question.")
          .expect(Locator.attr("data-slot", "workflows-needs-you"))
          .toHaveText("2 need you");
      })
  );

  it("names the launch card a run still waits on after Go, and never leaves the list of what waits empty", () => {
    const going = runLine({
      status: "approved",
      awaitingGo: false,
      requestKinds: ["workflow_launch"],
    });

    assert.deepStrictEqual(
      [
        needsYouText(going),
        needsYouText({
          ...going,
          requestKinds: ["workflow_launch", "question"],
        }),
        needsYouText({ ...going, requestKinds: [], needsYou: false }),
      ],
      [
        Option.some("Waiting on you: its launch card."),
        Option.some("Waiting on you: its launch card and a question."),
        Option.none(),
      ]
    );
  });

  it.effect(
    "narrows the list by status and to the runs that need the user",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();
        const shown = () =>
          s
            .all(Locator.attr("data-run"))
            .map((node) => node.attrs?.["data-run"]);

        s.expect(chip(/^All/u))
          .toHaveAttribute("aria-pressed", "true")
          .expect(chip(/^Stopped/u))
          .toBeAbsent()
          .click(chip(/^Failed/u))
          .expect(chip(/^Failed/u))
          .toHaveAttribute("aria-pressed", "true");

        assert.deepStrictEqual(shown(), [FAILED]);

        s.click(chip(/^Needs you/u));

        assert.deepStrictEqual(shown(), [PROPOSED, RUNNING]);

        s.click(chip(/^Running/u));

        assert.deepStrictEqual(shown(), [RUNNING]);

        s.click(chip(/^All/u));

        assert.strictEqual(shown().length, 4);
      })
  );

  it.effect("opens a run's thread when its row is pressed", () =>
    Effect.gen(function* () {
      const s = yield* openPage();

      s.click(
        Locator.inside(run(RUNNING), Locator.attr("data-slot", "workflow-run"))
      ).emitted(WorkflowsPageEvents.OpenedRun({ threadId: NOTES_THREAD }));
    })
  );

  it.effect("says when there are no runs yet, and offers no filters", () =>
    Effect.gen(function* () {
      const s = yield* openPage(runsView([]));

      s.expect(Locator.attr("data-slot", "workflows-empty"))
        .toHaveText(
          "No workflow runs yet. A thread proposes one when it fans work out across nodes, and its launch card waits for your Go."
        )
        .expect(chip(/^All/u))
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "workflows-needs-you"))
        .toBeAbsent();
    })
  );
});

const shellProps = (route: Route) =>
  ({
    brainId: BRAIN_A,
    brains: [
      {
        brainId: BRAIN_A,
        name: "Attic",
        url: "https://attic.example",
        state: "live",
        problem: Option.none(),
        generation: 1,
      },
    ],
    route,
    panel: "none",
    overlay: "none",
    clientSettings: DEFAULT_SETTINGS,
    brainUrl: "https://attic.example",
  }) as const;

const placedProps = (
  node: Locator.Node,
  key: string
): ReadonlyArray<unknown> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  node.key === key
    ? [node.props]
    : []),
  ...(node.children ?? []).flatMap((child) => placedProps(child, key)),
];

const FOOT_LINKS = ["Scratch", "Scheduled", "Workflows", "Usage", "Settings"];

const footWorkflows = Locator.and(
  Locator.attr("data-slot", "footer-link"),
  HtmlLocator.role("button", { name: /^Workflows/u })
);

describe("the shell's foot", () => {
  it.effect(
    "carries the count of runs that need the user in the Workflows link, and opens the page",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps(
            Route.Thread({
              brainId: BRAIN_A,
              threadId: THREAD,
              approvalId: Option.none(),
            })
          )
        );

        s.loaded("sidebar", sidebar);

        assert.deepStrictEqual(
          placedProps(s.get(footWorkflows), "workflows-waiting:brain-attic"),
          [{}]
        );

        s.expect(footWorkflows)
          .toHaveAttribute("aria-current", false)
          .click(footWorkflows)
          .emitted(
            ShellFrameEvents.Navigate({ path: "/b/brain-attic/workflows" })
          );
      })
  );

  it.effect(
    "shows the count of runs that need the user, and nothing at none",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(WorkflowsWaitingNoDeps, {});

        s.loaded("runs", runsView())
          .expect(Locator.attr("data-slot", "count-badge"))
          .toHaveText("2")
          .expect(Locator.attr("data-slot", "workflows-waiting-words"))
          .toHaveText(", 2 need you")
          .loaded("runs", runsView([finishedRun, failedRun]))
          .expect(Locator.attr("data-slot", "count-badge"))
          .toBeAbsent();
      })
  );

  it.effect(
    "places the workflows page on its route, with its link current, and opens a run's thread with its work panel",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps(Route.Workflows({ brainId: BRAIN_A }))
        );

        s.loaded("sidebar", sidebar)
          .expect(footWorkflows)
          .toHaveAttributes({ "aria-current": "page" });

        assert.deepStrictEqual(placedProps(s.root, "workflows:brain-attic"), [
          { timeZone: DateTime.zoneToString(LOCAL_ZONE) },
        ]);

        s.childEmit(
          WorkflowsPageNoDeps,
          "workflows:brain-attic",
          WorkflowsPageEvents.OpenedRun({ threadId: NOTES_THREAD })
        ).emitted(
          ShellFrameEvents.ChangedPanel({ panel: "work" }),
          ShellFrameEvents.Navigate({ path: "/b/brain-attic/t/thread-notes" })
        );
      })
  );

  it.effect("lists Workflows between Scheduled and Usage in the foot", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(
          Route.Thread({
            brainId: BRAIN_A,
            threadId: THREAD,
            approvalId: Option.none(),
          })
        )
      );

      s.loaded("sidebar", sidebar);

      assert.deepStrictEqual(
        s
          .all(Locator.attr("data-slot", "footer-link"))
          .map((node) =>
            FOOT_LINKS.find((label) => Locator.textOf(node).startsWith(label))
          ),
        FOOT_LINKS
      );
    })
  );

  it.effect(
    "names the page in the phone header and the tab title, and marks no project current",
    () =>
      Effect.gen(function* () {
        const bubble = Locator.and(
          Locator.attr("data-slot", "project-bubble"),
          Locator.attr("data-project", PROJECT)
        );
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps(
            Route.Thread({
              brainId: BRAIN_A,
              threadId: THREAD,
              approvalId: Option.none(),
            })
          )
        );

        s.loaded("sidebar", viewOf({ ...sidebarState, rows: [gardenRow] }))
          .expect(bubble)
          .toHaveAttributes({ "aria-current": "true" })
          .props(shellProps(Route.Workflows({ brainId: BRAIN_A })))
          .expect(Locator.text("Attic / Workflows"))
          .toExist()
          .expect(bubble)
          .toHaveAttribute("aria-current", false);

        assert.deepStrictEqual(
          [
            titleOf(
              Option.some(sidebarState),
              Route.Workflows({ brainId: BRAIN_A }),
              Option.none()
            ),
            titleOf(
              Option.none(),
              Route.Workflows({ brainId: BRAIN_A }),
              Option.none()
            ),
          ],
          ["Workflows · Cairn", "Workflows · Cairn"]
        );
      })
  );

  it.effect("closes the phone drawer when a run is opened", () =>
    Effect.gen(function* () {
      const drawer = Locator.attr("data-slot", "drawer");
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(Route.Workflows({ brainId: BRAIN_A }))
      );

      s.loaded("sidebar", sidebar)
        .click(HtmlLocator.role("button", { name: "Open menu" }))
        .expect(drawer)
        .toHaveAttributes({ "data-open": "true" })
        .childEmit(
          WorkflowsPageNoDeps,
          "workflows:brain-attic",
          WorkflowsPageEvents.OpenedRun({ threadId: NOTES_THREAD })
        )
        .emitted(
          ShellFrameEvents.ChangedPanel({ panel: "work" }),
          ShellFrameEvents.Navigate({ path: "/b/brain-attic/t/thread-notes" })
        )
        .expect(drawer)
        .toHaveAttributes({ "data-open": "false" });
    })
  );
});
