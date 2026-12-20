import { Option } from "effect";
import { describe, expect, it } from "vitest";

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
        word: "stopped",
        tone: "neutral",
        facts: [],
        body: [],
      },
    ]);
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
