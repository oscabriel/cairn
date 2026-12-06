// Scene tests for the transcript's subagent rows (plan 6C), drawn through the transcript's own row
// view from a parent's view as the wire projects it: the group sits after the work that spawned
// it and before the model's next words, a group of three folds behind one line that toggles
// through the transcript's own Message, a started child's row links to its thread with its state
// from its shell row, a group with nothing live dims, the way back heads a child's transcript
// below the history control, and classic (no shell rows passed) makes no subagent item at all.

import { shellRow } from "@cairn/client-logic/ShellRowTestKit";
import type { SubagentRequest } from "@cairn/client-logic/SubagentRollup";
import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { ConversationView } from "@cairn/protocol/Thread";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { Message } from "./Message.ts";
import { freshUi } from "./Model.ts";
import type { ThreadUi } from "./Model.ts";
import { transcriptOf } from "./Rows.ts";
import type { ListItem } from "./Rows.ts";
import { rowScene } from "./RowScene.ts";
import { rowView } from "./RowView.ts";
import type { SubagentShells } from "./Subagents.ts";
import { subagentShellsOf, withSubagentItems } from "./Subagents.ts";
// Registers the views the row frame draws, as the frame does when it loads.
import "./SubagentRows.ts";

const PARENT = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0001");

const childId = (n: number) =>
  ThreadId.make(
    `01890a5d-ac96-774b-bcce-b302099a${String(n).padStart(4, "0")}`
  );

const DESCRIPTIONS = ["Count the files", "Read the README", "List the docs"];

const brief = (index: number, fields: Record<string, Schema.Json>) => ({
  id: `call-${String(index)}`,
  toolTaskId: index,
  tool: "subagent_spawn",
  kind: "brief",
  summary: DESCRIPTIONS[index] ?? "",
  status: "pending",
  askedAt: 1001 + index,
  expiresAt: 9000,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  payload: null,
  answer: null,
  decidedBy: null,
  reason: null,
  route: "user",
  escalatedAt: null,
  supersedes: null,
  started: null,
  briefHash: null,
  mirrorOf: null,
  ...fields,
});

const registryItem = (index: number, fields: Record<string, Schema.Json>) => ({
  threadId: childId(11 + index),
  conversationId: 2 + index,
  anchorTaskId: 7,
  briefApprovalId: `call-${String(index)}`,
  description: DESCRIPTIONS[index] ?? "",
  dispatch: {
    spec: null,
    resolved: {
      spec: "faux/scripted",
      model: { provider: "faux", modelId: "scripted" },
      thinkingLevel: null,
      priced: false,
    },
    previewed: null,
    dispatchedAt: 2000,
  },
  isolation: "shared",
  worktree: null,
  status: "working",
  wake: "answer",
  settlements: [],
  runs: [],
  delivered: 0,
  questions: {},
  inputs: {},
  ...fields,
});

const SETTLED = {
  status: "settled",
  settlements: [
    {
      seq: 1,
      outcome: "completed",
      answerEntry: 9,
      reportedAt: 14_000,
      inputs: [],
    },
  ],
  delivered: 1,
};

/** A parent that asked for three children in one step, then said so, with `docs` beside it. */
const parentView = (docs: Record<string, Schema.Json>) =>
  Schema.decodeSync(ConversationView)({
    conversation: { id: 1 },
    entries: [
      {
        id: 1,
        conversationId: 1,
        kind: "pi.user",
        model: [
          {
            role: "user",
            content: [{ type: "text", text: "delegate it" }],
            timestamp: 900,
          },
        ],
      },
      {
        id: 2,
        conversationId: 1,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: DESCRIPTIONS.map((description, index) => ({
              type: "toolCall",
              id: `c${String(index)}`,
              name: "subagent_spawn",
              arguments: { description, brief: "Do it." },
            })),
            stopReason: "toolUse",
            timestamp: 1000,
          },
        ],
      },
      ...DESCRIPTIONS.map((_, index) => ({
        id: 3 + index,
        conversationId: 1,
        kind: "pi.tool-result",
        model: [
          {
            role: "toolResult",
            toolCallId: `c${String(index)}`,
            toolName: "subagent_spawn",
            content: [
              { type: "text", text: "The brief is waiting for the user's Go." },
            ],
            isError: false,
            timestamp: 1001 + index,
          },
        ],
      })),
      {
        id: 6,
        conversationId: 1,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: "Waiting for Go." }],
            stopReason: "stop",
            timestamp: 1100,
          },
        ],
      },
    ],
    docs,
  });

const stateOf = (
  view: ConversationView,
  hasMoreHistory = false
): ThreadViewState => ({
  seq: 0,
  view,
  entriesOffset: 0,
  hasMoreHistory,
  older: [],
});

const shellsOf = (
  rows: ReadonlyArray<ThreadShell>,
  requests: ReadonlyArray<readonly [ThreadId, SubagentRequest]> = []
): SubagentShells => ({
  children: new Map(rows.map((row) => [row.id, row] as const)),
  requests: new Map(requests),
  parentTitle: Option.some("Plan the port"),
});

const itemsOf = (
  state: ThreadViewState,
  ui: ThreadUi
): ReadonlyArray<ListItem> =>
  withSubagentItems(
    transcriptOf(PARENT, Option.some(state), ui, Option.none()).items,
    Option.some(state),
    ui
  );

const groupOf = (items: ReadonlyArray<ListItem>): ListItem => {
  const group = items.find((item) => item.kind === "subagents");

  if (group === undefined) {
    throw new Error("no subagent group");
  }

  return group;
};

/** A toggle names its group; any other message, its tag. */
const sentOf = (message: Message): string =>
  Message.guards.ToggledWorkGroup(message) ? message.groupId : message._tag;

/** A scene of `item` drawn by the row view, with `shells` for its subagent rows. */
const sceneOf = (item: ListItem, shells: Option.Option<SubagentShells>) =>
  HtmlScene.make(
    rowScene(
      (h) =>
        rowView(h, item, {
          threadId: PARENT,
          workspaceRoot: Option.none(),
          highlightedLanguages: [],
          highlightedCode: 0,
          copiedRowId: Option.none(),
          expanded: false,
          retryPrompt: Option.none(),
          history: "idle",
          historyCursor: Option.none(),
          subagents: shells,
        }),
      sentOf
    ),
    {}
  );

const group = Locator.testId("subagent-group");

const tally = Locator.attr("data-slot", "subagent-tally");

const parentTitle = Locator.attr("data-slot", "parent-title");

const child = (id: number) => Locator.attr("data-child-thread-id", childId(id));

/** A class token among an element's classes. */
const hasClass = (name: string) => new RegExp(`(?:^|\\s)${name}(?:\\s|$)`, "u");

const ui = freshUi(Option.some(PARENT));

describe("the subagent rows", () => {
  it("place one group after the spawning step and before the model's next words", () => {
    const items = itemsOf(
      stateOf(
        parentView({
          "cairn.approvals": {
            items: Object.fromEntries(
              [0, 1, 2].map((i) => [`call-${String(i)}`, brief(i, {})])
            ),
          },
        })
      ),
      ui
    );

    const kinds = items.map((item) => item.kind);
    const groupAt = kinds.indexOf("subagents");

    const answer = items.findIndex(
      (item) =>
        item.kind === "message" && item.message.text === "Waiting for Go."
    );

    expect(kinds.filter((kind) => kind === "subagents")).toHaveLength(1);
    expect(groupAt).toBeGreaterThan(0);
    expect(groupAt).toBeLessThan(answer);
    expect(
      items.slice(groupAt + 1, answer).every((item) => item.kind !== "work")
    ).toBeTruthy();
  });

  it.effect(
    "folds three children behind one line that toggles through the transcript",
    () => {
      const item = groupOf(
        itemsOf(
          stateOf(
            parentView({
              "cairn.approvals": {
                items: Object.fromEntries(
                  [0, 1, 2].map((i) => [`call-${String(i)}`, brief(i, {})])
                ),
              },
            })
          ),
          ui
        )
      );

      return Effect.gen(function* () {
        const scene = yield* sceneOf(item, Option.some(shellsOf([])));

        scene
          .expect(group)
          .toHaveAttribute("data-count", "3")
          .expect(group)
          .toHaveAttribute("data-active", "true")
          .expect(Locator.testId("subagent-group-toggle"))
          .toHaveText(/3 subagents/u)
          .expect(tally)
          .toHaveText("3 need you")
          .expect(Locator.testId("subagent-row"))
          .toBeAbsent()
          .click(Locator.testId("subagent-group-toggle"))
          .expect(Locator.testId("sent"))
          .toHaveText("subagents:c0")
          .expectNone();
      });
    }
  );

  it.effect(
    "links each started child to its thread, its state from its own row",
    () => {
      const view = parentView({
        "cairn.approvals": {
          items: Object.fromEntries(
            [0, 1, 2].map((i) => [
              `call-${String(i)}`,
              brief(i, {
                status: "accepted",
                started: { childThreadId: childId(11 + i) },
              }),
            ])
          ),
        },
        "cairn.subagents": {
          items: {
            a: registryItem(0, SETTLED),
            b: registryItem(1, {}),
            c: registryItem(2, {}),
          },
        },
      });

      const expanded = { ...ui, expandedWorkGroupIds: ["subagents:c0"] };
      const item = groupOf(itemsOf(stateOf(view), expanded));

      const shells = shellsOf([
        shellRow(11),
        shellRow(12, { activity: "running" }),
        shellRow(13, { activity: "failed", lastError: Option.some("boom") }),
      ]);

      return Effect.gen(function* () {
        const scene = yield* sceneOf(item, Option.some(shells));

        scene
          .expect(Locator.testId("subagent-row"))
          .toHaveCount(3)
          .expect(child(11))
          .toHaveAttribute("href", `/t/${childId(11)}`)
          .expect(child(11))
          .toHaveAttribute("data-state", "done")
          .expect(child(12))
          .toHaveAttribute("data-state", "working")
          .expect(child(13))
          .toHaveAttribute("data-state", "failed")
          .expect(tally)
          .toHaveText("1 working · 1 done · 1 failed")
          .expectNone();
      });
    }
  );

  it.effect("dims a folded group once none of its children works", () => {
    const view = parentView({
      "cairn.approvals": {
        items: Object.fromEntries(
          [0, 1, 2].map((i) => [
            `call-${String(i)}`,
            brief(i, { status: "accepted" }),
          ])
        ),
      },
      "cairn.subagents": {
        items: {
          a: registryItem(0, SETTLED),
          b: registryItem(1, SETTLED),
          c: registryItem(2, SETTLED),
        },
      },
    });

    return Effect.gen(function* () {
      const scene = yield* sceneOf(
        groupOf(itemsOf(stateOf(view), ui)),
        Option.some(shellsOf([shellRow(11), shellRow(12), shellRow(13)]))
      );

      scene
        .expect(group)
        .toHaveAttribute("data-active", "false")
        .expect(group)
        .toHaveAttribute("class", hasClass("text-ink-3"))
        .expect(tally)
        .toHaveText("3 done")
        .expect(Locator.attr("data-slot", "subagent-meta"))
        .toHaveText("12s")
        .expectNone();
    });
  });

  it.effect(
    "heads a child's transcript with the way back, below the history control",
    () => {
      const view = Schema.decodeSync(ConversationView)({
        conversation: { id: 2 },
        entries: [],
        docs: {
          "cairn.child": {
            key: "call-0",
            parentThreadId: PARENT,
            parentConversationId: 1,
            rootThreadId: PARENT,
            depth: 1,
          },
        },
      });

      const items = itemsOf(
        stateOf(view, true),
        freshUi(Option.some(childId(11)))
      );

      expect(items.map((item) => item.kind)).toStrictEqual([
        "history",
        "parent-link",
      ]);

      const [, link] = items;

      if (link === undefined) {
        throw new Error("no way back");
      }

      return Effect.gen(function* () {
        const scene = yield* sceneOf(link, Option.some(shellsOf([])));

        scene
          .expect(Locator.testId("subagent-parent-link"))
          .toHaveAttribute("href", `/t/${PARENT}`)
          .expect(parentTitle)
          .toHaveText("Plan the port")
          .expect(parentTitle)
          .toHaveAttribute("class", hasClass("truncate"));
      });
    }
  );

  it.effect(
    "draws nothing for a subagent item without the shell rows, as on classic",
    () => {
      const item = groupOf(
        itemsOf(
          stateOf(
            parentView({
              "cairn.approvals": {
                items: Object.fromEntries(
                  [0, 1, 2].map((i) => [`call-${String(i)}`, brief(i, {})])
                ),
              },
            })
          ),
          ui
        )
      );

      return Effect.gen(function* () {
        const scene = yield* sceneOf(item, Option.none());

        scene.expect(group).toBeAbsent().expectNone();
      });
    }
  );

  it("keeps one array while nothing it reads changed", () => {
    const state = stateOf(parentView({}));

    const base = transcriptOf(
      PARENT,
      Option.some(state),
      ui,
      Option.none()
    ).items;

    expect(withSubagentItems(base, Option.some(state), ui)).toBe(
      withSubagentItems(base, Option.some(state), ui)
    );
  });
});

describe("the shell rows the subagent rows read", () => {
  it("narrows to the open thread's children and keeps one object while they are unchanged", () => {
    const parent = shellRow(1, { title: "Plan the port" });

    const lineage = Option.some({
      parentThreadId: parent.id,
      relationshipToParent: "subagent" as const,
      rootThreadId: parent.id,
    });

    const childShell = shellRow(11, { lineage });
    const other = shellRow(5);

    const snapshot = {
      snapshotSequence: 1,
      projects: [],
      threads: [parent, childShell, other],
    };

    const first = subagentShellsOf(Option.some(snapshot), parent.id);

    expect([...first.children.keys()]).toStrictEqual([childShell.id]);

    // An unrelated row changed: the same object.
    const second = subagentShellsOf(
      Option.some({
        ...snapshot,
        threads: [parent, childShell, shellRow(5, { title: "Renamed" })],
      }),
      parent.id
    );

    expect(second).toBe(first);

    const third = subagentShellsOf(
      Option.some({
        ...snapshot,
        threads: [
          parent,
          shellRow(11, { lineage, activity: "running" }),
          other,
        ],
      }),
      parent.id
    );

    expect(third).not.toBe(first);

    // From the child: its parent's title for the way back.
    expect(
      subagentShellsOf(Option.some(snapshot), childShell.id).parentTitle
    ).toStrictEqual(Option.some("Plan the port"));
  });
});
