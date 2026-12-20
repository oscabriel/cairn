import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { abandonedNotice } from "../../../packages/harness/src/hands/HandRun.ts";
import { traceSegments } from "../src/features/thread/ToolPresentation.ts";
import {
  deriveFromItems,
  findMatches,
  makeRowsMemo,
  outboxLabel,
  parseTranscriptItems,
  subagentTally,
  unsentOutbox,
  userPromptsOf,
  userTurnsOf,
} from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  OutboxEntry,
  SubagentChild,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { stopBadgeText } from "../src/features/thread/TranscriptView.ts";
import { NO_LIVE_TEXT } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { approvalLine, approvalOf } from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"],
  data: TranscriptItem["data"] = null
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data,
  truncated: false,
});

const user = (entryId: number, text: string) =>
  item(entryId, "user", [
    { role: "user", content: text, timestamp: STARTED + entryId * 1000 },
  ]);

const assistant = (
  entryId: number,
  blocks: TranscriptItem["content"],
  stopReason = "stop"
) =>
  item(entryId, "assistant", [
    {
      role: "assistant",
      content: blocks,
      timestamp: STARTED + entryId * 1000,
      model: "claude-sonnet-5-5",
      stopReason,
      usage: { input: 1200, output: 300, cost: { total: 0.0123 } },
    },
  ]);

const toolCall = (
  id: string,
  name: string,
  args: TranscriptItem["content"]
) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

const toolResult = (
  entryId: number,
  callId: string,
  toolName: string,
  text: string,
  isError = false
) =>
  item(entryId, "tool_result", [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content: [{ type: "text", text }],
      isError,
      durationMs: 1500,
      timestamp: STARTED + entryId * 1000,
    },
  ]);

const decidedCall = (
  entryId: number,
  callId: string,
  details: { readonly decision: string; readonly why?: string }
) =>
  item(entryId, "tool_result", [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName: "hand_command",
      content: [{ type: "text", text: "So it did not run." }],
      isError: true,
      details,
      timestamp: STARTED + entryId * 1000,
    },
  ]);

const notice = (entryId: number, text: string) =>
  item(entryId, "notice", null, { text });

const declinedCall = (entryId: number, callId: string) =>
  decidedCall(entryId, callId, { decision: "declined" });

const handCommand = (id: string, command: string) =>
  toolCall(id, "hand_command", { command });

const handAsk = (
  id: string,
  command: string,
  status: RequestedApproval["status"]
) =>
  approvalLine(
    id,
    approvalOf(
      {
        _tag: "tool_gate",
        toolName: "hand_command",
        summary: `${command}\n\nOn mac, in /Users/me/beds.`,
      },
      { status, requestedAt: DateTime.makeUnsafe(STARTED + 2500) }
    )
  );

const settled = (overrides: Partial<DeriveContext> = {}): DeriveContext => ({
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
  ...overrides,
});

const tags = (rows: ReadonlyArray<TimelineRow>) => rows.map((row) => row._tag);

const turnItems: ReadonlyArray<TranscriptItem> = [
  user(1, "Plan the raised beds"),
  assistant(
    2,
    [
      { type: "text", text: "Reading the plot notes." },
      toolCall("call-read", "read_file", { path: "notes/plot.md" }),
      toolCall("call-bash", "bash", { command: "ls beds" }),
    ],
    "toolUse"
  ),
  toolResult(3, "call-read", "read_file", "south fence, 4m"),
  toolResult(
    4,
    "call-bash",
    "bash",
    "ls: beds: No such file\n[exit code 2]",
    true
  ),
  assistant(5, [{ type: "text", text: "Three beds along the south fence." }]),
];

const foldOf = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => (row._tag === "TurnFold" ? [row] : []));

const groupOf = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => (row._tag === "WorkGroup" ? [row] : []));

const child = (
  threadId: string,
  word: string,
  tone: SubagentChild["tone"],
  spawnedAt: number
): SubagentChild => ({
  threadId,
  title: threadId,
  word,
  tone,
  spawnedAtMs: Option.some(STARTED + spawnedAt * 1000),
});

const timed = (kind: "edit" | "command", durationMs: number) => ({
  kind,
  durationMs: Option.some(durationMs),
});

const BEDS = "thr-beds";

const note = (entryId: number, data: TranscriptItem["data"], text: string) =>
  item(
    entryId,
    "note",
    [{ role: "user", content: text, timestamp: STARTED + entryId * 1000 }],
    data
  );

const settlement = (
  overrides: Record<string, TranscriptItem["data"]> = {}
) => ({
  _tag: "Settlement",
  childThreadId: BEDS,
  runId: "run-1",
  outcome: "completed",
  errorClass: null,
  check: { status: "met", detail: null },
  title: "Measure the beds",
  workspace: { _tag: "ProjectCheckout", branch: null, path: null },
  summary: {
    text: "South bed 4m, north bed 3m.",
    from: "report",
    status: "done",
    truncated: true,
  },
  errorDetail: null,
  wakesPaused: false,
  ...overrides,
});

const spawnTurn: ReadonlyArray<TranscriptItem> = [
  user(1, "Measure the beds"),
  assistant(
    2,
    [
      toolCall("call-spawn", "subagent_spawn", {
        title: "Measure the beds",
        task: "Measure each bed.",
      }),
    ],
    "toolUse"
  ),
  toolResult(3, "call-spawn", "subagent_spawn", "Starting."),
  assistant(
    4,
    [
      { type: "text", text: "Checking the plot meanwhile." },
      toolCall("call-bash", "bash", { command: "ls beds" }),
      toolCall("call-send", "subagent_send", {
        thread_id: BEDS,
        message: "Include the paths.",
      }),
    ],
    "toolUse"
  ),
  toolResult(5, "call-bash", "bash", "south\nnorth"),
  toolResult(6, "call-send", "subagent_send", "Sent."),
  assistant(7, [{ type: "text", text: "Started a subagent on the beds." }]),
];

const notesOf = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => (row._tag === "SubagentNote" ? [row.note] : []));

const SENDING: OutboxEntry = {
  requestId: "req-1",
  text: "Water the beds",
  attachments: [],
  steer: false,
  state: "sending",
  afterEntryId: 5,
};

const ACCEPTED: OutboxEntry = { ...SENDING, state: "accepted" };

const statusesWith = (approvals: ReadonlyArray<ApprovalLine>) =>
  groupOf(
    deriveFromItems(
      [
        user(1, "Build the beds"),
        assistant(
          2,
          [handCommand("call-a", "make a"), handCommand("call-b", "make b")],
          "toolUse"
        ),
        toolResult(
          3,
          "call-a",
          "hand_command",
          "Its request closed before anybody answered it, so it did not run.",
          true
        ),
        toolResult(
          4,
          "call-b",
          "hand_command",
          "make: no rule\n[exit code 2]",
          true
        ),
        assistant(5, [{ type: "text", text: "Nothing was built." }]),
      ],
      settled({ approvals, expandAll: true })
    )
  )[0];

const headed = (stopping: boolean) =>
  deriveFromItems(
    [user(1, "Build the beds")],
    settled({ phase: "working", stopping })
  ).flatMap((row) => (row._tag === "WorkingHeader" ? [row.phase] : []));

describe("the transcript model", () => {
  it("folds a settled turn's work and keeps the answer outside the fold", () => {
    const rows = deriveFromItems(turnItems, settled());
    const [fold] = foldOf(rows);
    const answer = rows.at(-1);

    expect(tags(rows)).toStrictEqual(["User", "TurnFold", "Assistant"]);
    expect(fold?.failures).toBe(1);
    expect(fold?.label).toMatch(/1 read.*1 command/u);
    expect(answer?._tag === "Assistant" && answer.isTerminal).toBeTruthy();
    expect(answer?._tag === "Assistant" && answer.text).toBe(
      "Three beds along the south fence."
    );
  });

  it("pairs each tool call with its result when the fold opens", () => {
    const [fold] = foldOf(deriveFromItems(turnItems, settled()));
    const rows = deriveFromItems(
      turnItems,
      settled({ expandedTurns: new Set([fold?.foldKey ?? ""]) })
    );
    const [group] = groupOf(rows);
    const [read, bash] = group?.items ?? [];

    expect(group?.items.map((work) => work.status)).toStrictEqual([
      "done",
      "failed",
    ]);
    expect(read?.summary).toContain("notes/plot.md");
    expect(bash?.summary).toContain("ls beds");
    expect(
      bash?.result.pipe(Option.map((result) => result.isError))
    ).toStrictEqual(Option.some(true));
  });

  it("keeps a working turn open with the live reply above the working timer", () => {
    const rows = deriveFromItems(
      turnItems.slice(0, 3),
      settled({
        phase: "working",
        runStartedAtMs: Option.some(STARTED),
        live: { ...NO_LIVE_TEXT, text: "Tomatoes go in the" },
      })
    );

    expect(tags(rows)).not.toContain("TurnFold");
    expect(tags(rows).slice(-2)).toStrictEqual([
      "LiveAssistant",
      "WorkingHeader",
    ]);
  });

  it("leaves a just-stopped turn open and names it once another follows", () => {
    const stoppedTurn: ReadonlyArray<TranscriptItem> = [
      user(1, "Water the beds"),
      assistant(
        2,
        [toolCall("call-1", "bash", { command: "sleep 60" })],
        "toolUse"
      ),
      toolResult(3, "call-1", "bash", ""),
      assistant(4, [], "aborted"),
    ];
    const justStopped = deriveFromItems(
      stoppedTurn,
      settled({ phase: "stopped" })
    );
    const [fold] = foldOf(
      deriveFromItems(
        [...stoppedTurn, user(5, "Try again"), assistant(6, [])],
        settled()
      )
    );

    expect(foldOf(justStopped)).toStrictEqual([]);
    expect(tags(justStopped)).toContain("WorkItem");
    expect(fold?.label).toMatch(/^You stopped/u);
  });

  it("hides tool calls when the visibility says so", () => {
    const rows = deriveFromItems(
      turnItems,
      settled({ visibility: "hideAll", expandAll: true })
    );

    expect(tags(rows)).not.toContain("WorkGroup");
    expect(tags(rows)).not.toContain("WorkItem");
  });

  it("finds text inside a folded turn and says which fold to open", () => {
    const rows = deriveFromItems(turnItems, settled({ expandAll: true }));
    const [first] = findMatches(rows, "plot.md");

    expect(Option.isSome(first?.turnKey ?? Option.none())).toBeTruthy();
    expect(findMatches(rows, "   ")).toStrictEqual([]);
  });

  it("lists the user's prompts and pairs each with its answer", () => {
    const rows = deriveFromItems(turnItems, settled());

    expect(userPromptsOf(parseTranscriptItems(turnItems))).toStrictEqual([
      "Plan the raised beds",
    ]);
    expect(userTurnsOf(rows)).toStrictEqual([
      {
        key: "entry:1",
        prompt: "Plan the raised beds",
        answer: "Three beds along the south fence.",
      },
    ]);
  });

  it("shows what the user typed when a command expanded it", () => {
    const [entry] = parseTranscriptItems([
      item(
        1,
        "user",
        [{ role: "user", content: '<skill name="prune">Cut.</skill>' }],
        { from: "user", typed: "/skill:prune" }
      ),
    ]);

    expect(entry?._tag === "User" && entry.text).toBe("/skill:prune");

    const [plain] = parseTranscriptItems([
      item(1, "user", [{ role: "user", content: "hello" }], { from: "user" }),
    ]);

    expect(plain?._tag === "User" && plain.text).toBe("hello");
  });

  it("counts the nested calls pi-ai records beside a tool result", () => {
    const [entry] = parseTranscriptItems([
      item(1, "tool_result", [
        {
          role: "toolResult",
          toolCallId: "call-code",
          toolName: "execute",
          content: [{ type: "text", text: "ran" }],
          details: { nestedCalls: [{ id: "ignored" }] },
          nestedCalls: {
            calls: [
              { id: "n-1", name: "read", status: "ok", durationMs: 4 },
              { id: "n-2", name: "bash", status: "error", error: "exit 1" },
            ],
            complete: true,
          },
          isError: false,
          timestamp: STARTED,
        },
      ]),
    ]);
    const [bare] = parseTranscriptItems([
      toolResult(2, "call-bare", "bash", "done"),
    ]);

    expect(entry?._tag === "ToolResult" && entry.nestedCalls).toBe(2);
    expect(bare?._tag === "ToolResult" && bare.nestedCalls).toBe(0);
  });

  it("keeps the rows it derived while nothing they read has changed", () => {
    const memo = makeRowsMemo();
    const entries = parseTranscriptItems(turnItems);
    const context = settled();
    const inputs = [NO_LIVE_TEXT, "showAll"];
    const first = memo.rows(entries, context, inputs);

    expect(memo.rows(entries, context, [...inputs])).toBe(first);
    expect(memo.rows(entries, context, [NO_LIVE_TEXT, "hideAll"])).not.toBe(
      first
    );
  });

  it("drops live tools and the working timer once the run settles", () => {
    const live = {
      ...NO_LIVE_TEXT,
      tools: [
        {
          callId: "call-live",
          name: "bash",
          status: "running" as const,
          argsPreview: '{"command":"sleep 9"}',
        },
      ],
      toolOutput: { "call-live": "tick" },
    };
    const working = deriveFromItems(
      turnItems.slice(0, 1),
      settled({ phase: "working", live })
    );
    const idle = deriveFromItems(
      turnItems.slice(0, 1),
      settled({ phase: "idle", live })
    );

    expect(tags(working)).toContain("LiveWork");
    expect(tags(working).at(-1)).toBe("WorkingHeader");
    expect(tags(idle)).not.toContain("LiveWork");
    expect(tags(idle)).not.toContain("WorkingHeader");
  });

  it("places subagents after the turn that spawned them and tallies a group", () => {
    const items = [
      ...turnItems,
      user(6, "Now water them"),
      assistant(7, [{ type: "text", text: "Watered." }]),
    ];
    const rows = deriveFromItems(
      items,
      settled({
        children: [
          child("one", "Working", "working", 2),
          child("two", "Settled", "neutral", 3),
          child("three", "Settled", "neutral", 4),
        ],
      })
    );
    const at = tags(rows).indexOf("Subagents");
    const group = rows[at];

    expect(tags(rows).slice(at - 1, at + 3)).toStrictEqual([
      "TurnFold",
      "Subagents",
      "Assistant",
      "User",
    ]);
    expect(group?._tag === "Subagents" && group.label).toBe(
      "3 subagents · 1 working · 2 settled"
    );
    expect(group?._tag === "Subagents" && group.expanded).toBeFalsy();
    expect(
      subagentTally([
        child("ask-a", "Needs approval", "waiting", 1),
        child("ask-b", "Needs approval", "waiting", 2),
        child("ask-c", "Needs answer", "waiting", 3),
      ])
    ).toBe("3 subagents · 2 need approval · 1 needs answer");
    expect(subagentTally([child("solo", "Failed", "failed", 1)])).toBe(
      "1 subagent · 1 failed"
    );
  });

  it("places a directly spawned subagent right after the step that started it", () => {
    const children = [
      child(BEDS, "Working", "working", 2),
      child("thr-paths", "Settled", "neutral", 2),
    ];
    const [fold] = foldOf(deriveFromItems(spawnTurn, settled({ children })));
    const open = deriveFromItems(
      spawnTurn,
      settled({ children, expandedTurns: new Set([fold?.foldKey ?? ""]) })
    );
    const at = tags(open).indexOf("Subagents");
    const spawnRow = open[at - 1];

    expect(fold?.label).toMatch(/1 command · 1 agent · 1 tool call$/u);
    expect(
      spawnRow?._tag === "WorkItem" &&
        Option.map(spawnRow.item.tool, (tool) => tool.name)
    ).toStrictEqual(Option.some("subagent_spawn"));
    expect(spawnRow?._tag === "WorkItem" && spawnRow.item.summary).toBe(
      'Started subagent "Measure the beds"'
    );
    expect(tags(open).slice(at + 1, at + 3)).toStrictEqual([
      "Assistant",
      "WorkGroup",
    ]);
    expect(groupOf(open)[0]?.items.map((work) => work.summary)).toStrictEqual([
      "$ ls beds",
      'Messaged subagent "thr-beds"',
    ]);
  });

  it("tallies directly spawned subagents with no brief approval behind them", () => {
    const rows = deriveFromItems(
      spawnTurn,
      settled({
        approvals: [],
        children: [
          child(BEDS, "Working", "working", 2),
          child("thr-paths", "Settled", "neutral", 2),
        ],
      })
    );
    const group = rows.find((row) => row._tag === "Subagents");

    expect(tags(rows)).toStrictEqual([
      "User",
      "TurnFold",
      "Subagents",
      "Assistant",
    ]);
    expect(group?._tag === "Subagents" && group.label).toBe(
      "2 subagents · 1 working · 1 settled"
    );
  });

  it("shows a settlement as a quiet note that opens the parent's reply to it", () => {
    const items = [
      ...spawnTurn,
      note(8, settlement(), "[Subagent settled]"),
      assistant(9, [{ type: "text", text: "The south bed is 4m." }]),
    ];
    const [parsed] = parseTranscriptItems([note(8, settlement(), "x")]);
    const rows = deriveFromItems(items, settled());
    const [shown] = notesOf(rows);

    expect(
      parsed?._tag === "Note" && Option.map(parsed.note, (read) => read._tag)
    ).toStrictEqual(Option.some("Settlement"));
    expect(tags(rows)).toStrictEqual([
      "User",
      "TurnFold",
      "Assistant",
      "SubagentNote",
      "Assistant",
    ]);
    expect(shown).toStrictEqual({
      kind: "settlement",
      childThreadId: BEDS,
      title: "Measure the beds",
      hand: Option.none(),
      handTitle: Option.none(),
      word: "finished",
      tone: "done",
      facts: ["done-when met", "summary cut short"],
      body: [{ format: "markdown", text: "South bed 4m, north bed 3m." }],
    });
    expect(rows.at(-1)?._tag === "Assistant" && rows.at(-1)).toMatchObject({
      text: "The south bed is 4m.",
      isTerminal: true,
    });
  });

  it("says why a settlement failed and names a child its note leaves untitled", () => {
    const rows = deriveFromItems(
      [
        user(1, "Measure the beds"),
        assistant(2, [{ type: "text", text: "Started." }]),
        note(
          3,
          settlement({
            outcome: "failed",
            errorClass: "usage_limit",
            check: { status: "not_run", detail: "The run failed." },
            title: null,
            summary: null,
            errorDetail: "The provider's limit was reached.",
            wakesPaused: true,
          }),
          "[Subagent settled]"
        ),
        note(
          4,
          {
            _tag: "Settlement",
            childThreadId: BEDS,
            runId: "run-0",
            outcome: "stopped",
            errorClass: null,
            check: null,
          },
          "Cairn note"
        ),
      ],
      settled({ children: [child(BEDS, "Failed", "failed", 1)] })
    );

    expect(notesOf(rows)).toStrictEqual([
      {
        kind: "settlement",
        childThreadId: BEDS,
        title: BEDS,
        hand: Option.none(),
        handTitle: Option.none(),
        word: "failed",
        tone: "failed",
        facts: ["usage limit", "done-when not run", "wakes paused"],
        body: [
          { format: "plain", text: "The provider's limit was reached." },
          { format: "plain", text: "Done-when: The run failed." },
        ],
      },
      {
        kind: "settlement",
        childThreadId: BEDS,
        title: BEDS,
        hand: Option.none(),
        handTitle: Option.none(),
        word: "stopped",
        tone: "neutral",
        facts: [],
        body: [],
      },
    ]);
  });

  it("says a run on a hand in the words of its thread, and corrects it apart", () => {
    const onMac = {
      title: "Measure the beds",
      check: null,
      summary: null,
      workspace: { _tag: "HandFolder", hand: "mac", folder: "/Users/me/beds" },
    };
    const unknown = {
      outcome: "failed",
      errorClass: "unknown",
      errorDetail: "Outcome unknown. mac has no record of it.",
    };
    const corrects = {
      ...unknown,
      ending: "unknown",
      recordedAt: "2026-12-20T17:58:39.587Z",
    };
    const rows = deriveFromItems(
      [
        user(1, "Measure the beds"),
        assistant(2, [{ type: "text", text: "Started." }]),
        note(
          3,
          settlement({ ...onMac, ...unknown, handEnding: "unknown" }),
          "x"
        ),
        note(
          4,
          settlement({
            ...onMac,
            outcome: "failed",
            errorClass: "transport_error",
            handEnding: "never_started",
          }),
          "x"
        ),
        note(
          5,
          settlement({
            ...onMac,
            outcome: "stopped",
            handEnding: "never_started",
          }),
          "x"
        ),
        note(
          6,
          settlement({
            ...onMac,
            handTitle: "Potting shed Mac",
            handEnding: "confirmed",
            corrects,
          }),
          "x"
        ),
        note(
          7,
          settlement({
            ...onMac,
            outcome: "failed",
            errorClass: "transport_error",
            handEnding: "never_started",
            corrects,
          }),
          "x"
        ),
      ],
      settled()
    );

    expect(
      notesOf(rows).map(({ facts, kind, word }) => [kind, word, ...facts])
    ).toStrictEqual([
      ["settlement", "outcome unknown"],
      ["settlement", "not started"],
      ["settlement", "stopped", "nothing was started"],
      ["correction", "finished"],
      ["correction", "not started"],
    ]);
    expect(notesOf(rows).at(0)?.body).toStrictEqual([
      { format: "plain", text: "mac has no record of it." },
    ]);
    expect(notesOf(rows).at(-1)).toMatchObject({
      handTitle: Option.none(),
      body: [
        {
          format: "plain",
          text: "First recorded as outcome unknown; nothing was started there. Nothing was run again.",
        },
      ],
    });
    expect(notesOf(rows).at(-2)).toMatchObject({
      hand: Option.some("mac"),
      handTitle: Option.some("Potting shed Mac"),
      body: [
        {
          format: "plain",
          text: "First recorded as outcome unknown; it really finished. Nothing was run again.",
        },
      ],
    });
  });

  it("counts a declined call apart from a failed one", () => {
    const items = [
      user(1, "Build the beds"),
      assistant(
        2,
        [
          toolCall("call-a", "hand_command", { command: "make a" }),
          toolCall("call-b", "hand_command", { command: "make b" }),
        ],
        "toolUse"
      ),
      declinedCall(3, "call-a"),
      toolResult(
        4,
        "call-b",
        "hand_command",
        "Declined by make\n[exit code 2]",
        true
      ),
      assistant(5, [{ type: "text", text: "Nothing was built." }]),
    ];
    const rows = deriveFromItems(items, settled({ expandAll: true }));

    expect(foldOf(rows)[0]).toMatchObject({ failures: 1, declined: 1 });
    expect(groupOf(rows)[0]).toMatchObject({ failures: 1, declined: 1 });
    expect(groupOf(rows)[0]?.items.map(({ status }) => status)).toStrictEqual([
      "declined",
      "failed",
    ]);
  });

  it("tells a command nobody answered from a declined and a failed one", () => {
    expect(
      statusesWith([
        handAsk("ask-a", "make a", "cancelled"),
        handAsk("ask-b", "make b", "answered"),
      ])
    ).toMatchObject({
      failures: 1,
      declined: 0,
      items: [
        { status: "unanswered", summary: "Not answered: $ make a" },
        { status: "failed" },
      ],
    });
    expect(
      statusesWith([
        handAsk("ask-a", "make a", "cancelled"),
        handAsk("ask-again", "make a", "answered"),
      ])
    ).toMatchObject({
      failures: 1,
      unknown: 1,
      items: [
        {
          status: "ended",
          summary: "Ended before it finished: $ make a",
        },
        { status: "failed" },
      ],
    });
  });

  it("reads a decline kept before hands marked one as declined", () => {
    const rows = deriveFromItems(
      [
        user(1, "Build the beds"),
        assistant(
          2,
          [
            handCommand("call-a", "make a"),
            toolCall("call-b", "hand_edit", { diff: "+one" }),
            toolCall("call-c", "bash", { command: "make c" }),
            handCommand("call-d", "make d"),
            handCommand("call-e", "echo"),
            handCommand("call-f", "echo"),
            handCommand("call-g", "echo"),
            toolCall("call-h", "hand_edit", { diff: "+two" }),
            handCommand("call-i", "make i"),
          ],
          "toolUse"
        ),
        toolResult(
          3,
          "call-a",
          "hand_command",
          "Declined, so it did not run.",
          true
        ),
        toolResult(
          4,
          "call-b",
          "hand_edit",
          "Declined, so nothing was changed.",
          true
        ),
        toolResult(5, "call-c", "bash", "Declined, so it did not run.", true),
        item(6, "tool_result", [
          {
            role: "toolResult",
            toolCallId: "call-d",
            toolName: "hand_command",
            content: [{ type: "text", text: "Declined, so it did not run." }],
            isError: true,
            details: { decision: "unanswered", why: "stopped" },
            timestamp: STARTED + 6000,
          },
        ]),
        toolResult(7, "call-e", "hand_command", "Declined, so it did not run."),
        toolResult(
          8,
          "call-f",
          "hand_command",
          "Declined, so it did not run.\n[exit code 2]",
          true
        ),
        toolResult(
          9,
          "call-g",
          "hand_command",
          "Declined, so it did not run.\n[exit code 0]",
          true
        ),
        toolResult(
          10,
          "call-h",
          "hand_edit",
          "Declined, so it did not run.",
          true
        ),
        {
          ...toolResult(
            11,
            "call-i",
            "hand_command",
            "Declined, so it did not run.",
            true
          ),
          truncated: true,
        },
        assistant(12, [{ type: "text", text: "Nothing was built." }]),
      ],
      settled({ expandAll: true })
    );

    expect(groupOf(rows)[0]?.items.map(({ status }) => status)).toStrictEqual([
      "declined",
      "declined",
      "failed",
      "unanswered",
      "done",
      "failed",
      "failed",
      "ended",
      "failed",
    ]);
  });

  it("takes the mark on a result nobody answered over any approval", () => {
    const rows = deriveFromItems(
      [
        user(1, "Build the beds"),
        assistant(2, [handCommand("call-a", "make a")], "toolUse"),
        decidedCall(3, "call-a", { decision: "unanswered", why: "stopped" }),
        assistant(4, [{ type: "text", text: "Nothing was built." }]),
      ],
      settled({ expandAll: true })
    );

    expect(foldOf(rows)[0]).toMatchObject({ failures: 0, unknown: 0 });
    expect(
      rows.flatMap((row) => (row._tag === "WorkItem" ? [row.item] : []))
    ).toMatchObject([
      { status: "unanswered", summary: "Not answered: $ make a" },
    ]);
  });

  it("counts a command with no exit code as unknown, not as failed", () => {
    const rows = deriveFromItems(
      [
        user(1, "Build the beds"),
        assistant(2, [handCommand("call-a", "make a")], "toolUse"),
        toolResult(
          3,
          "call-a",
          "hand_command",
          "digging\n[ended with no exit code]",
          true
        ),
        assistant(4, [{ type: "text", text: "The bed may be dug." }]),
      ],
      settled()
    );

    expect(foldOf(rows)[0]).toMatchObject({ failures: 0, unknown: 1 });
  });

  it("says why a spawn was refused while its turn is folded", () => {
    const why =
      "Potting shed Mac cannot be reached (port 22.5). Nothing started.\nMore.";
    const rows = deriveFromItems(
      [
        user(1, "Plant on the Mac"),
        assistant(
          2,
          [
            toolCall("call-a", "subagent_spawn", {
              title: "Beds",
              hand: "mac",
            }),
            toolCall("call-b", "subagent_spawn", {
              title: "Beds",
              hand: "mac",
            }),
          ],
          "toolUse"
        ),
        toolResult(3, "call-a", "subagent_spawn", why, true),
        toolResult(4, "call-b", "subagent_spawn", why, true),
        assistant(5, [{ type: "text", text: "The Mac is away." }]),
      ],
      settled()
    );

    expect(foldOf(rows)[0]).toMatchObject({
      failures: 2,
      refusals: ["Potting shed Mac cannot be reached (port 22.5)."],
    });
  });

  it("keeps the notice of a forced removal outside the fold", () => {
    const rows = deriveFromItems(
      [
        ...turnItems.slice(0, 4),
        notice(6, "The run completed on mac."),
        notice(7, abandonedNotice("Potting shed Mac (mac)")),
      ],
      settled()
    );

    expect(
      rows.flatMap((row) => (row._tag === "Notice" ? [row.text] : []))
    ).toStrictEqual([abandonedNotice("Potting shed Mac (mac)")]);
  });

  it("heads a run as stopping once its machine was asked to stop it", () => {
    expect(headed(true)).toStrictEqual(["stopping"]);
    expect(headed(false)).toStrictEqual(["working"]);
  });

  it("shows a child's question with its choices and leaves an unknown note as it was", () => {
    const rows = deriveFromItems(
      [
        user(1, "Measure the beds"),
        assistant(2, [{ type: "text", text: "Started." }]),
        note(
          3,
          {
            _tag: "Question",
            childThreadId: BEDS,
            approvalId: "apr-1",
            title: "Measure the beds",
            question: "Which fence?",
            options: ["South", "North"],
          },
          "[Subagent asks]"
        ),
        note(4, { _tag: "Mystery" }, 'Cairn note: {"_tag":"Mystery"}'),
      ],
      settled()
    );

    expect(notesOf(rows)).toStrictEqual([
      {
        kind: "question",
        childThreadId: BEDS,
        title: "Measure the beds",
        hand: Option.none(),
        handTitle: Option.none(),
        word: "asks",
        tone: "waiting",
        facts: [],
        body: [
          { format: "markdown", text: "Which fence?" },
          { format: "plain", text: "Choices: South · North" },
        ],
      },
    ]);
    expect(rows.find((row) => row._tag === "Notice")).toMatchObject({
      kind: "note",
      text: 'Cairn note: {"_tag":"Mystery"}',
    });
  });

  it("keeps a note that lands mid-run inside the running turn", () => {
    const rows = deriveFromItems(
      [
        user(1, "Measure the beds"),
        assistant(
          2,
          [toolCall("call-bash", "bash", { command: "ls beds" })],
          "toolUse"
        ),
        toolResult(3, "call-bash", "bash", "south"),
        note(4, settlement(), "[Subagent settled]"),
      ],
      settled({ phase: "working", runStartedAtMs: Option.some(STARTED) })
    );

    expect(tags(rows)).toStrictEqual([
      "User",
      "WorkItem",
      "SubagentNote",
      "WorkingHeader",
    ]);
  });

  it("keeps every row apart when a provider repeats a call's id", () => {
    const rows = deriveFromItems(
      [
        user(1, "Measure the beds"),
        assistant(
          2,
          [toolCall("call_0", "bash", { command: "ls" })],
          "toolUse"
        ),
        toolResult(3, "call_0", "bash", "south"),
        assistant(4, [{ type: "text", text: "One bed." }]),
        user(5, "Look again"),
        assistant(
          6,
          [toolCall("call_0", "bash", { command: "ls" })],
          "toolUse"
        ),
      ],
      settled({ phase: "working", expandAll: true })
    );
    const keys = rows.map((row) => row.key);

    expect(tags(rows).filter((tag) => tag === "WorkItem")).toHaveLength(2);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("draws a child's brief as a brain input, never as the user's message", () => {
    const items: ReadonlyArray<TranscriptItem> = [
      {
        offset: 1,
        entryId: 1,
        kind: "pi.user",
        role: "brain_input",
        from: null,
        content: [
          { role: "user", content: "Measure each bed.", timestamp: STARTED },
        ],
        data: null,
        truncated: false,
      },
      assistant(2, [{ type: "text", text: "South bed is 4m." }]),
    ];
    const rows = deriveFromItems(items, settled());

    expect(tags(rows)).toStrictEqual(["BrainInput", "Assistant"]);
    expect(rows[0]?._tag === "BrainInput" && rows[0].text).toBe(
      "Measure each bed."
    );
    expect(userPromptsOf(parseTranscriptItems(items))).toStrictEqual([]);
    expect(userTurnsOf(rows)).toStrictEqual([]);
  });

  it("leaves the time trace out until two calls are timed", () => {
    expect(traceSegments([timed("edit", 40)])).toStrictEqual([]);
    expect(
      traceSegments([timed("edit", 30), timed("command", 10)]).map(
        (segment) => [segment.kind, segment.share]
      )
    ).toStrictEqual([
      ["edit", 0.75],
      ["command", 0.25],
    ]);
  });

  it("marks replies cut by the output limit or a stop, even without tools", () => {
    const rows = deriveFromItems(
      [user(1, "Write it all"), assistant(2, [], "length")],
      settled()
    );
    const reply = rows.find((row) => row._tag === "Assistant");

    expect(reply?._tag === "Assistant" && reply.stopReason).toStrictEqual(
      Option.some("length")
    );
    expect(stopBadgeText(Option.some("length"))).toStrictEqual(
      Option.some("Output limit reached")
    );
    expect(stopBadgeText(Option.some("aborted"))).toStrictEqual(
      Option.some("Stopped")
    );
    expect(stopBadgeText(Option.some("stop"))).toStrictEqual(Option.none());
  });

  it("says which item and message to open for a match", () => {
    const [fold] = foldOf(deriveFromItems(turnItems, settled()));
    const rows = deriveFromItems(
      turnItems,
      settled({
        expandAll: true,
        expandedTurns: new Set([fold?.foldKey ?? ""]),
      })
    );
    const [inItem] = findMatches(rows, "south fence, 4m");
    const [inPrompt] = findMatches(rows, "raised beds");

    expect(Option.isSome(inItem?.itemKey ?? Option.none())).toBeTruthy();
    expect(inPrompt?.messageKey).toStrictEqual(Option.some("entry:1"));
  });

  it("shows a send at the end until the thread's own row has it", () => {
    const pending = deriveFromItems(turnItems, settled({ outbox: [SENDING] }));
    const last = pending.at(-1);
    const landed = parseTranscriptItems([
      ...turnItems,
      user(6, "Water the beds"),
    ]);

    expect(last?._tag === "Outbox" && last.label).toBe("Not sent yet");
    expect(unsentOutbox([ACCEPTED], landed)).toStrictEqual([]);
    expect(
      unsentOutbox([ACCEPTED, { ...ACCEPTED, requestId: "req-2" }], landed)
    ).toHaveLength(1);
    expect(
      unsentOutbox([{ ...ACCEPTED, afterEntryId: 6 }], landed)
    ).toHaveLength(1);
  });

  it("says whether an acknowledged send was sent, queued or steering", () => {
    expect(outboxLabel(ACCEPTED, "idle")).toBe("Sent");
    expect(outboxLabel(ACCEPTED, "working")).toBe("Queued");
    expect(outboxLabel({ ...ACCEPTED, steer: true }, "working")).toBe(
      "Steering"
    );
  });
});
