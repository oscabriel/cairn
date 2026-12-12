import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { deriveFromItems } from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import {
  applyEvent,
  emptyTranscript,
  NO_LIVE_TEXT,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import {
  ObserveList,
  ROW_KEY,
  ROW_REVISION,
} from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

interface Reply {
  readonly provider: string;
  readonly model: string;
  readonly level: Option.Option<string>;
  readonly tokens: number;
  readonly stop: string;
}

const SONNET: Reply = {
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  level: Option.some("high"),
  tokens: 20,
  stop: "stop",
};

const OPUS: Reply = { ...SONNET, model: "claude-opus-4-5" };

const userItem = (
  entryId: number,
  text: string,
  data: TranscriptItem["data"] = null
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [
    { role: "user", content: text, timestamp: STARTED + entryId * 1000 },
  ],
  data,
  truncated: false,
});

const replyItem = (
  entryId: number,
  text: string,
  reply: Reply
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "pi.assistant",
  role: "assistant",
  from: null,
  content: [
    {
      role: "assistant",
      content: [{ type: "text", text }],
      timestamp: STARTED + entryId * 1000,
      provider: reply.provider,
      model: reply.model,
      ...Option.match(reply.level, {
        onNone: () => ({}),
        onSome: (thinkingLevel) => ({ thinkingLevel }),
      }),
      stopReason: reply.stop,
      usage: {
        input: reply.tokens,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { total: 0 },
      },
    },
  ],
  data: null,
  truncated: false,
});

const compactionItem = (entryId: number, offset: number): TranscriptItem => ({
  offset,
  entryId,
  kind: "pi.compaction",
  role: "compaction",
  from: null,
  content: [
    {
      role: "user",
      content: [{ type: "text", text: "<summary>beds</summary>" }],
      timestamp: STARTED + entryId * 1000,
    },
  ],
  data: { reason: "manual" },
  truncated: false,
});

const failureItem = (entryId: number, error: string): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.compaction-failure",
  role: "compaction",
  from: null,
  content: [],
  data: { error },
  truncated: false,
});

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

const shape = (rows: ReadonlyArray<TimelineRow>) =>
  rows.map((row) => {
    if (row._tag === "User" || row._tag === "Assistant") {
      return `${row._tag}:${row.text}`;
    }

    return row._tag === "Divider"
      ? `Divider:${row.kind}:${row.text}`
      : row._tag;
  });

const rowsOf = (items: ReadonlyArray<TranscriptItem>) =>
  shape(deriveFromItems(items, settled));

const dividersOf = (items: ReadonlyArray<TranscriptItem>) =>
  deriveFromItems(items, settled).flatMap((row) =>
    row._tag === "Divider" ? [row] : []
  );

describe("model switch dividers", () => {
  it("draws one divider before the message whose reply came from another model", () => {
    assert.deepStrictEqual(
      rowsOf([
        userItem(1, "Plan the beds"),
        replyItem(2, "Three beds.", SONNET),
        userItem(3, "And the beans?"),
        replyItem(4, "North.", OPUS),
        userItem(5, "And the peas?"),
        replyItem(6, "South.", OPUS),
      ]),
      [
        "User:Plan the beds",
        "Assistant:Three beds.",
        "Divider:model:Switched to Opus 4.5 · High",
        "User:And the beans?",
        "Assistant:North.",
        "User:And the peas?",
        "Assistant:South.",
      ]
    );
  });

  it("draws the divider between two replies of one turn when the switch took effect inside it", () => {
    assert.deepStrictEqual(
      rowsOf([
        userItem(1, "Plan the beds"),
        replyItem(2, "Looking.", { ...SONNET, stop: "toolUse" }),
        replyItem(3, "Three beds.", OPUS),
      ]),
      [
        "User:Plan the beds",
        "Assistant:Looking.",
        "Divider:model:Switched to Opus 4.5 · High",
        "Assistant:Three beds.",
      ]
    );
  });

  it("marks a thinking level change only where both replies record their level", () => {
    const low = { ...OPUS, level: Option.some("low") };
    const unrecorded = { ...OPUS, level: Option.none() };

    assert.deepStrictEqual(
      [
        [OPUS, low],
        [OPUS, unrecorded],
        [unrecorded, low],
        [OPUS, OPUS],
      ].map(([first = OPUS, second = OPUS]) =>
        dividersOf([
          userItem(1, "one"),
          replyItem(2, "a", first),
          userItem(3, "two"),
          replyItem(4, "b", second),
        ]).map((row) => row.text)
      ),
      [["Switched to Opus 4.5 · Low"], [], [], []]
    );
  });

  it("names a switch to a model without thinking by its name alone", () => {
    assert.deepStrictEqual(
      dividersOf([
        userItem(1, "one"),
        replyItem(2, "a", OPUS),
        userItem(3, "two"),
        replyItem(4, "b", {
          ...OPUS,
          provider: "opencode-go",
          model: "kimi-k2",
          level: Option.some("off"),
        }),
      ]).map((row) => row.text),
      ["Switched to Kimi K2"]
    );
  });
});

const compacted: ReadonlyArray<TranscriptItem> = [
  compactionItem(9, 0),
  { ...userItem(5, "Keep going"), offset: 1 },
  { ...replyItem(6, "Still here.", { ...OPUS, tokens: 180_400 }), offset: 2 },
  { ...userItem(10, "And now?"), offset: 3 },
  { ...replyItem(11, "Fresh.", { ...OPUS, tokens: 12_300 }), offset: 4 },
];

describe("compaction dividers", () => {
  it("count the tokens of the last reply before the compaction and the first after it", () => {
    assert.deepStrictEqual(
      dividersOf(compacted).map((row) => [row.kind, row.tokens]),
      [["compaction", Option.some({ before: 180_400, after: 12_300 })]]
    );
  });

  it("carry no count until a reply after the compaction is measured", () => {
    assert.deepStrictEqual(
      dividersOf(compacted.slice(0, 4)).map((row) => row.tokens),
      [Option.none()]
    );
  });

  it("carry the error of a compaction that failed", () => {
    assert.deepStrictEqual(
      dividersOf([
        userItem(1, "one"),
        replyItem(2, "a", OPUS),
        failureItem(3, "Summarization failed: overloaded"),
      ]).map((row) => [row.kind, row.failure, row.tokens]),
      [
        [
          "compaction",
          Option.some("Summarization failed: overloaded"),
          Option.none(),
        ],
      ]
    );
  });
});

const transcriptOf = (items: ReadonlyArray<TranscriptItem>) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: items.length,
      items,
    },
  });

const sceneOf = (items: ReadonlyArray<TranscriptItem>) =>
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

    return s
      .loaded("detail", detailOf(threadRecord()))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcriptOf(items))
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }));
  });

const divider = (kind: string) =>
  Locator.and(
    Locator.attr("data-slot", "transcript-divider"),
    Locator.attr("data-kind", kind)
  );

describe("the transcript draws", () => {
  it.effect("a model switch as a divider naming the new model", () =>
    Effect.gen(function* () {
      const s = yield* sceneOf([
        userItem(1, "Plan the beds"),
        replyItem(2, "Three beds.", SONNET),
        userItem(3, "And the beans?"),
        replyItem(4, "North.", OPUS),
      ]);

      s.expect(divider("model")).toHaveText("Switched to Opus 4.5 · High");
    })
  );

  it.effect("a compaction with the tokens before and after it", () =>
    Effect.gen(function* () {
      const s = yield* sceneOf(compacted);

      s.expect(divider("compaction")).toHaveText(
        "Context compacted 180.4k → 12.3k tokens"
      );
    })
  );

  it.effect(
    "a compaction's counts once the reply after it lands, and measures the row again",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneOf(compacted.slice(0, 4));
        const listItem = Locator.attr(`data-${ROW_KEY}`, "entry:9");

        s.expect(divider("compaction"))
          .toHaveText("Context compacted")
          .expect(listItem)
          .toHaveAttribute(`data-${ROW_REVISION}`, /d:Context compacted:$/u)
          .loaded("transcript", transcriptOf(compacted))
          .expect(divider("compaction"))
          .toHaveText("Context compacted 180.4k → 12.3k tokens")
          .expect(listItem)
          .toHaveAttribute(
            `data-${ROW_REVISION}`,
            /d:Context compacted 180\.4k → 12\.3k tokens:$/u
          );
      })
  );

  it.effect("a failed compaction in the failed tone with its reason", () =>
    Effect.gen(function* () {
      const s = yield* sceneOf([
        userItem(1, "one"),
        replyItem(2, "a", OPUS),
        failureItem(3, "Summarization failed: overloaded"),
      ]);

      s.expect(divider("compaction"))
        .toHaveText(
          "Context compaction failed· Summarization failed: overloaded"
        )
        .expect(divider("compaction"))
        .toHaveAttribute("data-failed", "true")
        .expect(divider("compaction"))
        .toHaveAttribute("class", /text-tone-failed/u)
        .expect(Locator.attr("data-slot", "divider-detail"))
        .toHaveAttributes({
          title: "Summarization failed: overloaded",
          class: /\bmin-w-0 truncate\b/u,
        });
    })
  );

  it.effect(
    "a Steer mark on a message that steered a running turn, and none on others",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneOf([
          userItem(1, "Plan the beds"),
          userItem(2, "Use the south fence", {
            from: "user",
            requestId: "req_steer",
            steered: true,
          }),
          replyItem(3, "Three beds along the south fence.", OPUS),
        ]);
        const mark = Locator.attr("data-slot", "steer-mark");
        const users = Locator.attr("data-role", "user");

        assert.deepStrictEqual(
          Locator.all(s.root, users).map((row) => [
            Locator.textOf(row).includes("south fence"),
            Locator.query(row, mark) !== undefined,
          ]),
          [
            [false, false],
            [true, true],
          ]
        );

        s.expect(mark)
          .toHaveText("Steer")
          .expect(mark)
          .toHaveAttribute("title", "Steered the running turn");
      })
  );
});
