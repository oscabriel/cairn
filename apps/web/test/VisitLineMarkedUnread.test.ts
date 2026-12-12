import { rewoundVisit } from "@cairn/domain/aggregates/ThreadVisit";
import { RunId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { visitStep } from "../src/features/thread/ThreadVisits.ts";
import type {
  ShownThread,
  ThreadVisitsModel,
} from "../src/features/thread/ThreadVisits.ts";
import {
  deriveFromItems,
  withVisitLine,
} from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { NO_LIVE_TEXT } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { AT, PROJECT, THREAD } from "./Fixtures.ts";

const STARTED = DateTime.toEpochMillis(AT);

const at = (millis: number) => DateTime.makeUnsafe(STARTED + millis);

const userAt = (entryId: number, text: string, ms: number): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [{ role: "user", content: text, timestamp: STARTED + ms }],
  data: null,
  truncated: false,
});

const answerAt = (
  entryId: number,
  text: string,
  ms: number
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
      timestamp: STARTED + ms,
      model: "claude-sonnet-4-5",
      stopReason: "stop",
      usage: { input: 10, output: 10, cost: { total: 0 } },
    },
  ],
  data: null,
  truncated: false,
});

const twoRuns: ReadonlyArray<TranscriptItem> = [
  userAt(1, "Plan the raised beds", 0),
  answerAt(2, "Three beds along the south fence.", 1000),
  userAt(3, "And the beans?", 60_000),
  answerAt(4, "North.", 61_000),
];

const nextMessage = userAt(5, "And the peas?", 90_000);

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

const ENDED = at(62_000);

const shownThread = (
  lastVisitedAt: Option.Option<DateTime.Utc>
): ShownThread => ({
  threadId: THREAD,
  projectId: PROJECT,
  lineage: Option.none(),
  title: Option.some("Garden planner"),
  model: Option.none(),
  run: {
    activity: "idle",
    runId: Option.some(RunId.make("run-garden-2")),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.some(at(60_500)),
    endedAt: Option.some(ENDED),
  },
  requestedAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  lastVisitedAt,
});

const opened: ThreadVisitsModel = {
  visible: true,
  watchedLive: false,
  markedRun: Option.none(),
  lineShown: false,
};

const lineOf = (thread: ShownThread): Option.Option<number> => {
  const step = visitStep(opened, Option.some(thread));

  return step._tag === "Visit" ? step.line : Option.none();
};

const shape = (rows: ReadonlyArray<TimelineRow>) =>
  rows.map((row) =>
    row._tag === "User" || row._tag === "Assistant" ? row.text : row._tag
  );

const placed = (
  items: ReadonlyArray<TranscriptItem>,
  line: Option.Option<number>
) => shape(withVisitLine(deriveFromItems(items, settled), line));

describe("the visit line of a thread marked unread", () => {
  const line = lineOf(shownThread(Option.some(rewoundVisit(ENDED))));

  it("sits before the answer of the run marked unread", () => {
    assert.deepStrictEqual(placed(twoRuns, line), [
      "Plan the raised beds",
      "Three beds along the south fence.",
      "And the beans?",
      "VisitLine",
      "North.",
    ]);
  });

  it("stays there when the user sends the next message", () => {
    assert.deepStrictEqual(placed([...twoRuns, nextMessage], line), [
      "Plan the raised beds",
      "Three beds along the south fence.",
      "And the beans?",
      "VisitLine",
      "North.",
      "And the peas?",
    ]);
  });

  it("keeps a real visit where it was", () => {
    assert.deepStrictEqual(
      lineOf(shownThread(Option.some(at(30_000)))),
      Option.some(STARTED + 30_000)
    );
  });
});
