import { checkpointRefOf, CommitId } from "@cairn/domain/aggregates/Checkpoint";
import type {
  CapturedCheckpoint,
  CheckpointCapture,
} from "@cairn/domain/aggregates/Checkpoint";
import type {
  ChangedFiles,
  CheckpointLine,
} from "@cairn/domain/views/ChangedFilesView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ChangedFilesCardMessage,
  ChangedFilesCardNoDeps,
  changedFilesHeight,
  MintChangesRequest,
} from "../src/features/thread/changes/ChangedFilesCard.ts";
import { ChangesRoom } from "../src/features/thread/changes/ChangesLayout.ts";
import {
  ChangesPanelMessage,
  ChangesPanelNoDeps,
  RevealChangedFile,
} from "../src/features/thread/changes/ChangesPanel.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import type { ChangesFocus } from "../src/features/thread/PanelRequests.ts";
import {
  PanelResize,
  PanelTabNavigation,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import {
  deriveFromItems,
  withChangedFiles,
} from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import type { ChangesSummary } from "../src/queries/ChangesWire.ts";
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
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const COMMIT = CommitId.make("a".repeat(40));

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

const user = (entryId: number, text: string, atMs: number) =>
  item(entryId, "user", [{ role: "user", content: text, timestamp: atMs }]);

const reply = (entryId: number, text: string, atMs: number) =>
  item(entryId, "assistant", [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: atMs,
      content: [{ type: "text", text }],
    },
  ]);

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

const file = (path: string, added: number, removed: number) => ({
  path,
  added: Option.some(added),
  removed: Option.some(removed),
});

const captured = (
  turn: number,
  files: CapturedCheckpoint["files"],
  omittedFiles = 0
): CapturedCheckpoint => ({
  _tag: "Captured",
  ref: checkpointRefOf(THREAD, turn),
  commit: COMMIT,
  since: Option.none(),
  files,
  omittedFiles,
});

const line = (
  turn: number,
  atMs: number,
  capture: CheckpointCapture
): CheckpointLine => ({
  turn,
  runId: Option.none(),
  at: DateTime.makeUnsafe(atMs),
  capture,
});

const shape = (rows: ReadonlyArray<TimelineRow>) =>
  rows.map((row) =>
    row._tag === "ChangedFiles" ? `card ${String(row.turn)}` : row._tag
  );

const TWO_RUNS = [
  user(1, "Plan the raised beds", STARTED + 1000),
  reply(2, "Three beds along the south fence.", STARTED + 2000),
  user(3, "Add a fourth", STARTED + 10_000),
  reply(4, "Added a fourth bed.", STARTED + 11_000),
];

const BEDS = [file("beds/south.ts", 4, 1), file("beds/north.ts", 2, 0)];

describe("where the changed-files card sits", () => {
  it("places a run's card under its last reply, before the next run's message, and none for a run that changed nothing", () => {
    const rows = deriveFromItems(TWO_RUNS, settled);

    assert.deepStrictEqual(
      shape(
        withChangedFiles(rows, [
          line(0, STARTED, captured(0, [])),
          line(1, STARTED + 5000, captured(1, BEDS)),
          line(2, STARTED + 12_000, captured(2, [])),
        ])
      ),
      ["User", "Assistant", "card 1", "User", "Assistant"]
    );
    assert.deepStrictEqual(
      shape(
        withChangedFiles(rows, [
          line(1, STARTED + 5000, {
            _tag: "Failed",
            reason: "git_failed",
            detail: Option.none(),
          }),
          line(2, STARTED + 12_000, captured(2, [file("plan.md", 1, 0)])),
        ])
      ),
      ["User", "Assistant", "User", "Assistant", "card 2"]
    );
    assert.strictEqual(withChangedFiles(rows, []), rows);
  });

  it("keeps a follow-up that ran in the same run on that run's one card, under its last reply", () => {
    const rows = deriveFromItems(
      [
        user(1, "Plan the raised beds", STARTED + 1000),
        reply(2, "Three beds.", STARTED + 2000),
        user(3, "And label them", STARTED + 3000),
        reply(4, "Labelled.", STARTED + 4000),
      ],
      settled
    );

    assert.deepStrictEqual(
      shape(
        withChangedFiles(rows, [line(1, STARTED + 5000, captured(1, BEDS))])
      ),
      ["User", "Assistant", "User", "Assistant", "card 1"]
    );
  });

  it("shows no card for a run that ended before the loaded transcript starts", () => {
    const rows = deriveFromItems(TWO_RUNS.slice(2), settled);

    assert.deepStrictEqual(
      shape(
        withChangedFiles(rows, [
          line(1, STARTED + 5000, captured(1, BEDS)),
          line(2, STARTED + 12_000, captured(2, BEDS)),
        ])
      ),
      ["User", "Assistant", "card 2"]
    );
  });
});

const card = Locator.attr("data-slot", "changed-files-card");

const fileButton = (path: string, turn: number) =>
  HtmlLocator.role("button", {
    name: `Show the changes to ${path} in run ${String(turn)}`,
  });

const changesRequest = (scope: string, path: Option.Option<string>) =>
  PanelRequest.Open({
    tab: PanelTab.Changes({
      focus: Option.some({ scope, path, request: "7" }),
      owner: Option.none(),
    }),
  });

describe("the changed-files card", () => {
  it.effect(
    "lists the run's files with their stats and opens a file's diff, the run's or the whole thread's in the Changes panel",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ChangedFilesCardNoDeps, {
          threadId: THREAD,
          turn: 2,
          capture: captured(2, BEDS),
        });

        s.expect(Locator.attr("data-slot", "changed-files-title"))
          .toHaveText("2 files changed in the folder during run 2")
          .expect(
            Locator.attr("data-slot", "diff-stat").pipe(
              Locator.inside(Locator.attr("data-slot", "changed-files-header"))
            )
          )
          .toHaveText("+6−1")
          .expect(fileButton("beds/north.ts", 2))
          .toHaveText("north.ts+2−0")
          .click(fileButton("beds/south.ts", 2))
          .expectExact(MintChangesRequest);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          scope: "run:2",
          path: Option.some("beds/south.ts"),
        });

        s.resolve(
          MintChangesRequest,
          ChangedFilesCardMessage.Minted({
            scope: "run:2",
            path: Option.some("beds/south.ts"),
            request: "7",
          })
        ).expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: changesRequest("run:2", Option.some("beds/south.ts")),
        });

        s.resolve(RequestPanel, Component.noop)
          .click(HtmlLocator.role("button", { name: "Whole thread" }))
          .expectExact(MintChangesRequest);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          scope: "thread",
          path: Option.none(),
        });

        s.resolve(
          MintChangesRequest,
          ChangedFilesCardMessage.Minted({
            scope: "thread",
            path: Option.none(),
            request: "7",
          })
        ).expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: changesRequest("thread", Option.none()),
        });

        s.resolve(RequestPanel, Component.noop)
          .click(HtmlLocator.role("button", { name: "View diff" }))
          .expectExact(MintChangesRequest);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          scope: "run:2",
          path: Option.none(),
        });

        s.resolve(
          MintChangesRequest,
          ChangedFilesCardMessage.Minted({
            scope: "run:2",
            path: Option.none(),
            request: "7",
          })
        )
          .expectExact(RequestPanel)
          .resolve(RequestPanel, Component.noop);
      })
  );

  it.effect(
    "frames its height off-screen from the rows its tree draws, folders included",
    () =>
      Effect.gen(function* () {
        const capture = captured(2, BEDS);
        const s = yield* HtmlScene.make(ChangedFilesCardNoDeps, {
          threadId: THREAD,
          turn: 2,
          capture,
        });
        const treeRows = 3;

        s.expect(
          Locator.tag("li").pipe(
            Locator.inside(Locator.attr("data-slot", "changed-files-tree"))
          )
        ).toHaveCount(treeRows);
        assert.strictEqual(changedFilesHeight(capture), 56 + treeRows * 28);
      })
  );

  it.effect(
    "folds a long list behind a toggle, says how many files were left out, and wraps its header on a narrow screen",
    () =>
      Effect.gen(function* () {
        const many = Array.from({ length: 9 }, (_, index) =>
          file(`beds/bed-${String(index + 1)}.ts`, 1, 0)
        );
        const s = yield* HtmlScene.make(ChangedFilesCardNoDeps, {
          threadId: THREAD,
          turn: 3,
          capture: captured(3, many, 2),
        });

        s.expect(Locator.attr("data-slot", "changed-files-title"))
          .toHaveText("11 files changed in the folder during run 3")
          .expect(Locator.attr("data-slot", "changed-files-header"))
          .toHaveAttribute("class", /(?:^|\s)flex-wrap(?:\s|$)/u)
          .expect(Locator.attr("data-slot", "changed-files-tree"))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "changed-files-omitted"))
          .toHaveText("2 more files not listed.")
          .click(HtmlLocator.role("button", { name: "Show the 9 files" }))
          .expect(Locator.attr("data-slot", "changed-files-file"))
          .toHaveCount(9)
          .click(Locator.attr("title", "beds"))
          .expect(Locator.attr("data-slot", "changed-files-file"))
          .toHaveCount(0);
      })
  );
});

const panelProps = (focus: ChangesFocus) => ({
  brainId: BRAIN_A,
  threadId: THREAD,
  focus: Option.some(focus),
  hasComposer: true,
});

const RUN_ONE: ChangesSummary = {
  checkpoints: [
    { turn: 0, at: AT, captured: true, files: 0 },
    { turn: 1, at: AT, captured: true, files: 2 },
    { turn: 2, at: AT, captured: true, files: 1 },
  ],
  range: Option.some({ from: 0, to: { _tag: "Checkpoint", turn: 1 } }),
  files: [
    {
      path: "a.md",
      kind: "text",
      added: Option.some(1),
      removed: Option.some(0),
    },
    {
      path: "b.md",
      kind: "text",
      added: Option.some(1),
      removed: Option.some(0),
    },
    {
      path: "tools.txt",
      kind: "text",
      added: Option.some(2),
      removed: Option.some(1),
    },
    {
      path: "zz.md",
      kind: "text",
      added: Option.some(1),
      removed: Option.some(0),
    },
  ],
  omittedFiles: 0,
};

const fileHeader = (path: string) =>
  Locator.attr("data-slot", "changes-file-header").pipe(
    Locator.inside(Locator.attr("data-changed-file", path))
  );

describe("the Changes panel a card opens", () => {
  it.effect("shows the run the card names and opens the file it names", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ChangesPanelNoDeps,
        panelProps({
          scope: "run:1",
          path: Option.some("zz.md"),
          request: "7",
        })
      );

      s.keepPending("checkpoints")
        .keepPending("summary")
        .expectMount(ChangesRoom())
        .subscription(
          'changes-focus:"7","run:1","zz.md"',
          ChangesPanelMessage.Focused({
            scope: "run:1",
            path: Option.some("zz.md"),
          })
        )
        .expect(HtmlLocator.role("combobox", { name: "Changes to show" }))
        .toHaveValue("run:1")
        .loaded("summary", RUN_ONE)
        .expectMount(RevealChangedFile({ path: "zz.md", count: 1 }))
        .expect(fileHeader("zz.md"))
        .toHaveAttribute("aria-expanded", "true")
        .expect(fileHeader("tools.txt"))
        .toHaveAttribute("aria-expanded", "true");
    })
  );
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

describe("the thread view", () => {
  it.effect(
    "draws the card under a run's reply once its folder's checkpoints load",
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
          projectRoot: Option.some("/home/gardener/garden"),
        });
        const view: ChangedFiles = {
          origin: Option.none(),
          baseline: Option.none(),
          turns: [line(1, STARTED + 5000, captured(1, BEDS))],
        };

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded(
            "transcript",
            applyEvent(
              emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
              {
                _tag: "Snapshot",
                window: {
                  entriesOffset: 0,
                  activeEntries: TWO_RUNS.length,
                  items: TWO_RUNS,
                },
              }
            )
          )
          .expectMount(ObserveList({ id: "transcript-thread-garden" }))
          .expect(card)
          .toBeAbsent()
          .loaded("checkpoints", { state: Option.some(view), cursor: 1 })
          .expect(Locator.attr("data-row-tag", "ChangedFiles"))
          .toHaveCount(1);

        assert.deepStrictEqual(
          placedProps(
            s.get(Locator.attr("data-row-tag", "ChangedFiles")),
            ChangedFilesCardNoDeps
          ),
          [{ threadId: THREAD, turn: 1, capture: captured(1, BEDS) }]
        );
      })
  );
});

describe("the side panel", () => {
  it.effect(
    "opens the Changes tab on the focus a card asked for, and keeps the panel's own choice when the launcher opens it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SidePanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
          root: Option.some("/home/gardener/garden"),
          initial: "none",
          terminal: true,
          changes: true,
          goal: true,
          keys: "page",
          escapeHeld: false,
          hasComposer: true,
        });
        const requests = `panel-requests:"${THREAD}"`;
        const focus = {
          scope: "run:2",
          path: Option.some("beds/south.ts"),
          request: "7",
        };
        const panelOf = () =>
          placedProps(
            s.get(Locator.attr("data-slot", "side-panel")),
            ChangesPanelNoDeps
          );

        s.subscription(
          requests,
          SidePanelMessage.GotRequest({
            request: PanelRequest.Open({
              tab: PanelTab.Changes({
                focus: Option.some(focus),
                owner: Option.none(),
              }),
            }),
          })
        )
          .emitted(
            SidePanelEvents.Changed({
              panel: "none",
              maximised: false,
              open: true,
              terminal: false,
            })
          )
          .expectMount(PanelResize())
          .expectMount(PanelTabNavigation());

        assert.deepStrictEqual(panelOf(), [
          {
            brainId: BRAIN_A,
            threadId: THREAD,
            focus: Option.some(focus),
            hasComposer: true,
          },
        ]);

        s.subscription(
          requests,
          SidePanelMessage.GotRequest({
            request: PanelRequest.Open({
              tab: PanelTab.Changes({
                focus: Option.none(),
                owner: Option.none(),
              }),
            }),
          })
        );

        assert.deepStrictEqual(panelOf(), [
          {
            brainId: BRAIN_A,
            threadId: THREAD,
            focus: Option.none(),
            hasComposer: true,
          },
        ]);
      })
  );
});
