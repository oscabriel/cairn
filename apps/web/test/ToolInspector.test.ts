import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  exitCodeOf,
  groupGrep,
  parseAnsi,
  stripAnsi,
  toolInspector,
  withoutExitCode,
} from "../src/features/thread/ToolInspector.ts";
import {
  DIFF_STAT_CACHE_LIMIT,
  diffLines,
  diffStatCacheSize,
  diffStatOf,
  editDiffStat,
  foldLabel,
  toolKindOf,
  toolSummary,
} from "../src/features/thread/ToolPresentation.ts";
import type {
  ChildTitles,
  ToolSettlement,
} from "../src/features/thread/ToolPresentation.ts";
import type { WorkItem } from "../src/features/thread/TranscriptModel.ts";
import { parseTranscriptItems } from "../src/features/thread/TranscriptParse.ts";

const ESC = String.fromCodePoint(27);

const InspectorMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String },
});

const workItem = (
  name: string,
  args: Schema.Json,
  output: string,
  isError: boolean,
  details?: Schema.Json
): WorkItem => ({
  key: "item:1",
  kind: name === "bash" ? "command" : "edit",
  tool: Option.some({
    callId: "call-1",
    name,
    args,
    argsText: JSON.stringify(args),
  }),
  thinking: Option.none(),
  result: Option.some({
    text: output,
    isError,
    images: [],
    htmlRender: Option.none(),
    delegation: Option.flatMap(
      settledCall(name, details),
      ({ delegation }) => delegation
    ),
    nestedCalls: 0,
    truncated: false,
  }),
  status: isError ? "failed" : "done",
  summary: name,
  durationMs: Option.some(1200),
  diffStat:
    name === "edit_file"
      ? Option.some(diffStatOf("south", "west\nnorth"))
      : Option.none(),
  liveOutput: Option.none(),
});

const settledCall = (
  toolName: string,
  details: Schema.Json | undefined,
  isError = false
): Option.Option<ToolSettlement> => {
  const [entry] = parseTranscriptItems([
    {
      offset: 1,
      entryId: 1,
      kind: "pi.tool-result",
      role: "tool_result",
      from: null,
      content: [
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName,
          content: [{ type: "text", text: isError ? "Refused." : "Done." }],
          isError,
          ...(details === undefined ? {} : { details }),
        },
      ],
      data: null,
      truncated: false,
    },
  ]);

  return entry?._tag === "ToolResult"
    ? Option.some({
        text: entry.text,
        isError: entry.isError,
        delegation: entry.delegation,
      })
    : Option.none();
};

const BEDS = "thr-beds";

const childTitles: ChildTitles = (threadId) =>
  threadId === BEDS ? Option.some("Measure the beds") : Option.none();

const summaryOf = (
  name: string,
  args: Schema.Json,
  details: Schema.Json | undefined
): string =>
  toolSummary(name, args, settledCall(name, details), false, childTitles);

const InspectorHost = Html.component({
  name: "InspectorHost",
  props: Schema.Struct({
    name: Schema.String,
    args: Schema.Json,
    output: Schema.String,
    isError: Schema.Boolean,
    details: Schema.optional(Schema.Json),
  }),
  model: Schema.Struct({ copied: Schema.Option(Schema.String) }),
  message: InspectorMessage,
}).make({
  init: () => ({ copied: Option.none() }),
  update: {
    Copied: ($, { key }) => $.evolve({ copied: Option.some(key) }),
  },
  view: (h, model) =>
    h.div.children(
      toolInspector(
        h,
        workItem(
          h.props.name,
          h.props.args,
          h.props.output,
          h.props.isError,
          h.props.details
        ),
        {
          copied: model.copied,
          onCopy: (key) => InspectorMessage.Copied({ key }),
        }
      )
    ),
});

const OLD_TITLE = "Potting\u200Bshed\tMac";

const SIDE = {
  hand: "mac",
  title: OLD_TITLE,
  folder: "/Users/me/beds",
  activity: "working",
  errorClass: null,
  standing: {
    hand: "mac",
    stop: "requested",
    linkLost: {
      since: "2026-12-20T17:58:39.587Z",
      detail: "No route to host",
      asked: true,
    },
    ending: null,
    leftover: false,
    correction: null,
  },
};

const LOCATIONS = {
  here: { name: "Attic", root: "/home/me/garden" },
  hands: [
    {
      name: "mac",
      title: OLD_TITLE,
      folder: { folder: "/Users/me/beds", isGit: true, branch: "main" },
      status: {
        reach: "reachable",
        detail: null,
        system: null,
        runtime: "ready",
        agent: { provider: "codex", state: "signed_out", version: null },
        checkedAt: "2026-12-20T17:58:39.587Z",
      },
      readiness: { _tag: "Unavailable", reason: "agent_signed_out" },
    },
  ],
};

const startedOn = (handTitle: string) =>
  summaryOf(
    "subagent_spawn",
    { title: "Beds", task: "Measure.", hand: "mac" },
    {
      childThreadId: BEDS,
      title: "Measure the beds",
      workspaceKind: "HandFolder",
      place: { _tag: "HandFolder", hand: "mac", folder: "/Users/me/beds" },
      handTitle,
      mode: "auto-accept-edits",
      status: "starting",
    }
  );

describe("a subagent tool that reaches a hand", () => {
  it("names the machine a subagent started on by its shown title", () => {
    expect(startedOn(OLD_TITLE)).toBe(
      'Started subagent "Measure the beds" on Potting shed Mac'
    );
    expect(startedOn("\u200B")).toBe(
      'Started subagent "Measure the beds" on mac'
    );
  });

  it("says a stop on a hand was asked for, not done", () => {
    const stopped = {
      childThreadId: BEDS,
      title: "Measure the beds",
      alreadyStopped: false,
    };

    expect(
      summaryOf(
        "subagent_stop",
        { thread_id: BEDS },
        { ...stopped, hand: "mac", onHand: SIDE }
      )
    ).toBe(
      'Asked Potting shed Mac to stop subagent "Measure the beds" · not confirmed yet'
    );
    expect(summaryOf("subagent_stop", { thread_id: BEDS }, stopped)).toBe(
      'Stopped subagent "Measure the beds"'
    );
  });

  it("names the machine by its title", () => {
    expect(
      summaryOf(
        "subagent_send",
        { thread_id: BEDS, message: "Go on." },
        {
          childThreadId: BEDS,
          title: "Measure the beds",
          delivery: "started",
          onHand: { ...SIDE, standing: null },
        }
      )
    ).toBe('Messaged subagent "Measure the beds" on Potting shed Mac');
    expect(summaryOf("subagent_locations", {}, LOCATIONS)).toBe(
      "Checked where subagents can run · this brain and 1 machine"
    );
  });

  it("checks a subagent with its machine and state, as the other tools do", () => {
    const line = { childThreadId: BEDS, title: "Measure the beds" };
    const one = { childThreadId: BEDS, count: 1, activeCount: 1 };

    expect(
      summaryOf(
        "subagent_status",
        { thread_id: BEDS },
        { ...one, children: [{ ...line, onHand: SIDE }] }
      )
    ).toBe(
      'Checked subagent "Measure the beds" on Potting shed Mac · stopping, connection lost'
    );
    expect(
      summaryOf(
        "subagent_status",
        { thread_id: BEDS },
        { ...one, children: [{ ...line, onHand: null }] }
      )
    ).toBe('Checked subagent "Measure the beds"');
    expect(summaryOf("subagent_status", { thread_id: BEDS }, one)).toBe(
      'Checked subagent "Measure the beds"'
    );
  });

  it.effect("shows where one subagent runs, its state and its model", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorHost, {
        name: "subagent_status",
        args: { thread_id: BEDS },
        output: "It has measured two of three.",
        isError: false,
        details: {
          childThreadId: BEDS,
          count: 1,
          activeCount: 1,
          children: [
            {
              childThreadId: BEDS,
              title: "Measure the beds",
              onHand: { ...SIDE, standing: null, model: "gpt-5.9-codex" },
            },
          ],
        },
      });

      s.expect(Locator.attr("data-slot", "tool-inspector")).toHaveText(
        /Potting shed Mac.*Folder.*beds.*Codex on Potting shed Mac chose gpt-5\.9-codex.*State then.*Working.*measured two of three/u
      );
    })
  );

  it.effect("lists each subagent with its place when one is on a machine", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorHost, {
        name: "subagent_status",
        args: {},
        output: "Two subagents.",
        isError: false,
        details: {
          childThreadId: null,
          count: 2,
          activeCount: 1,
          children: [
            { childThreadId: BEDS, title: "Measure the beds", onHand: SIDE },
            { childThreadId: "thr-path", title: "Lay a path", onHand: null },
          ],
        },
      });

      s.expect(Locator.attr("data-slot", "child-line"))
        .toHaveCount(2)
        .expect(HtmlLocator.role("list"))
        .toHaveText(
          /Measure the beds.*Potting shed Mac.*Stopping, connection lost.*…\/me\/beds.*Lay a path.*On this brain/u
        );
    })
  );

  it.effect("lists this brain and each machine in place of raw JSON", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorHost, {
        name: "subagent_locations",
        args: {},
        output: "- This brain",
        isError: false,
        details: LOCATIONS,
      });

      s.expect(Locator.attr("data-slot", "location"))
        .toHaveCount(2)
        .expect(HtmlLocator.role("list"))
        .toHaveText(
          /This brain.*Attic.*Ready.*\/home\/me\/garden.*Potting shed Mac.*main.*Codex signed out.*\/Users\/me\/beds/u
        );
    })
  );
});

describe("the tool inspector", () => {
  it("reads ANSI colors into classes and drops other escapes", () => {
    const segments = parseAnsi(
      `${ESC}[1;31merror${ESC}[0m: ${ESC}[32mok${ESC}[0m${ESC}[2K`
    );

    expect(segments).toStrictEqual([
      { text: "error", classes: ["ansi-fg-red", "ansi-bold"] },
      { text: ": ", classes: [] },
      { text: "ok", classes: ["ansi-fg-green"] },
    ]);
    expect(stripAnsi(`${ESC}[33mwarn${ESC}[0m`)).toBe("warn");
  });

  it("finds the exit code pi appends to a failed command", () => {
    const output = "ls: beds: No such file\n[exit code 2]";

    expect(exitCodeOf(output)).toStrictEqual(Option.some(2));
    expect(withoutExitCode(output)).toBe("ls: beds: No such file");
    expect(exitCodeOf("all good")).toStrictEqual(Option.none());
  });

  it("groups grep output by file", () => {
    expect(
      groupGrep("a.ts:3:const beds\na.ts:9:beds.push()\nb.ts:1:// beds")
    ).toStrictEqual([
      {
        path: "a.ts",
        matches: [
          { line: 3, text: "const beds" },
          { line: 9, text: "beds.push()" },
        ],
      },
      { path: "b.ts", matches: [{ line: 1, text: "// beds" }] },
    ]);
  });

  it("diffs an edit line by line", () => {
    const lines = diffLines("north\nsouth\neast", "north\nwest\neast");

    expect(lines.map((line) => `${line.kind}:${line.text}`)).toStrictEqual([
      "context:north",
      "removed:south",
      "added:west",
      "context:east",
    ]);
    expect(diffStatOf("a\nb", "a\nc\nd")).toStrictEqual({
      additions: 2,
      deletions: 1,
    });
  });

  it("counts an edit's lines once and keeps a bounded cache", () => {
    const args = { path: "beds.md", oldText: "a\nb", newText: "a\nc\nd" };
    const first = editDiffStat("edit", args);

    expect(first).toStrictEqual(Option.some({ additions: 2, deletions: 1 }));
    expect(Option.getOrUndefined(editDiffStat("edit", { ...args }))).toBe(
      Option.getOrUndefined(first)
    );

    for (let index = 0; index < DIFF_STAT_CACHE_LIMIT + 10; index += 1) {
      editDiffStat("edit", { oldText: String(index), newText: "x" });
    }

    expect(diffStatCacheSize()).toBe(DIFF_STAT_CACHE_LIMIT);
  });

  it("summarizes a call the way a person would say it", () => {
    expect(
      toolSummary("bash", { command: "pnpm check" }, Option.none(), false)
    ).toContain("pnpm check");
    expect(
      toolSummary("read_file", { path: "beds.md" }, Option.none(), false)
    ).toContain("beds.md");
    expect(
      foldLabel(
        Option.some(221_000),
        [{ kind: "edit", durationMs: Option.none() }],
        false
      )
    ).toBe("Worked for 3m 41s · 1 edit");
  });

  it("counts only starting a subagent as an agent step", () => {
    expect(
      [
        "subagent_spawn",
        "subagent_send",
        "subagent_status",
        "subagent_stop",
        "subagent_reply",
        "models",
        "ask_parent",
        "report",
      ].map(toolKindOf)
    ).toStrictEqual([
      "agent",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
    ]);
    expect(toolKindOf("spawn_subagent")).toBe("tool");
    expect(
      foldLabel(
        Option.none(),
        [
          { kind: toolKindOf("subagent_spawn"), durationMs: Option.none() },
          { kind: toolKindOf("subagent_spawn"), durationMs: Option.none() },
          { kind: toolKindOf("subagent_send"), durationMs: Option.none() },
        ],
        false
      )
    ).toBe("Worked · 2 agents · 1 tool call");
  });

  it("summarizes each delegation call from the details its result carries", () => {
    const spawned = {
      childThreadId: BEDS,
      title: "Measure the beds",
      model: "opencode-go/kimi-k2:high",
      workspaceKind: "ProjectCheckout",
      mode: "auto-accept-edits",
      status: "starting",
    };
    const stopped = { childThreadId: BEDS, title: "Measure the beds" };

    expect([
      summaryOf(
        "subagent_spawn",
        { title: "Beds", task: "Measure.", model: "opencode-go/kimi-k2:high" },
        spawned
      ),
      summaryOf("subagent_spawn", { title: "Beds", task: "Measure." }, spawned),
      summaryOf(
        "subagent_send",
        { thread_id: BEDS, message: "Also the paths." },
        { childThreadId: BEDS, title: null, delivery: "queued" }
      ),
      summaryOf(
        "subagent_status",
        {},
        { childThreadId: null, count: 3, activeCount: 2 }
      ),
      summaryOf(
        "subagent_status",
        { thread_id: BEDS },
        { childThreadId: BEDS, count: 1, activeCount: 0 }
      ),
      summaryOf(
        "subagent_stop",
        { thread_id: BEDS },
        { ...stopped, alreadyStopped: false }
      ),
      summaryOf(
        "subagent_stop",
        { thread_id: BEDS },
        { ...stopped, alreadyStopped: true }
      ),
      summaryOf(
        "subagent_reply",
        { approval_id: "apr-1", answer: "South." },
        { approvalId: "apr-1", childThreadId: BEDS }
      ),
      summaryOf(
        "models",
        { filter: "kimi" },
        { count: 12, currentModel: null, filter: "kimi" }
      ),
      summaryOf("models", {}, { count: 0, currentModel: null, filter: null }),
      summaryOf(
        "ask_parent",
        { question: "Which fence?\nThe plan names two." },
        { approvalId: "apr-2", status: "answered" }
      ),
      summaryOf(
        "report",
        { summary: "Two of three." },
        {
          status: "partial",
          summary: "Two of three beds measured.",
          artifacts: [],
        }
      ),
    ]).toStrictEqual([
      'Started subagent "Measure the beds" on kimi-k2:high',
      'Started subagent "Measure the beds"',
      'Messaged subagent "Measure the beds" · queued',
      "Checked 3 subagents · 2 working",
      'Checked subagent "Measure the beds"',
      'Stopped subagent "Measure the beds"',
      'Subagent "Measure the beds" had already stopped',
      'Answered subagent "Measure the beds"',
      'Listed 12 models matching "kimi"',
      "No models",
      "Asked the parent: Which fence? · answered",
      "Reported partial work: Two of three beds measured.",
    ]);
  });

  it("does not call a machine by the bare name a captain typed", () => {
    expect(
      toolSummary(
        "subagent_spawn",
        { title: "Measure the beds", task: "Measure.", hand: "mbp-shed" },
        Option.none(),
        true
      )
    ).toBe('Starting subagent "Measure the beds"');
  });

  it("falls back to the call's arguments when its details are missing or unreadable", () => {
    const beds = { title: "Measure the beds", task: "Measure." };
    const send = { thread_id: BEDS, message: "More." };

    expect([
      toolSummary(
        "subagent_spawn",
        beds,
        settledCall("subagent_spawn", undefined, true),
        false
      ),
      toolSummary("subagent_spawn", beds, Option.none(), true),
      summaryOf("subagent_spawn", beds, { childThreadId: 7 }),
      toolSummary("subagent_spawn", {}, Option.none(), false),
      toolSummary("subagent_send", send, Option.none(), false, childTitles),
      toolSummary("subagent_send", send, Option.none(), false),
      summaryOf("subagent_status", {}, undefined),
      summaryOf("subagent_stop", { thread_id: "thr-gone" }, null),
      toolSummary(
        "subagent_reply",
        {},
        settledCall("subagent_reply", undefined, true),
        false
      ),
      toolSummary("models", {}, Option.none(), true),
      toolSummary(
        "ask_parent",
        { question: "Which fence?" },
        Option.none(),
        true
      ),
      summaryOf(
        "report",
        { summary: "All three measured." },
        { status: "done" }
      ),
      toolSummary("report", {}, Option.none(), false),
    ]).toStrictEqual([
      'Start subagent "Measure the beds"',
      'Starting subagent "Measure the beds"',
      'Started subagent "Measure the beds"',
      "Start a subagent",
      'Message subagent "Measure the beds"',
      "Message a subagent",
      "Checked subagents",
      "Stopped a subagent",
      "Answer a subagent",
      "Listing models",
      "Asking the parent: Which fence?",
      "Reported: All three measured.",
      "Report to the parent",
    ]);
  });

  it.effect("shows a failed command with its exit code and a copy button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorHost, {
        name: "bash",
        args: { command: "ls beds" },
        output: "ls: beds: No such file\n[exit code 2]",
        isError: true,
      });

      s.expect(Locator.attr("data-slot", "tool-inspector"))
        .toExist()
        .expect(Locator.text("exit 2"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Copy command" }))
        .expect(HtmlLocator.role("button", { name: "Copied" }))
        .toExist();
    })
  );

  it.effect("shows no exit code under a command that completed", () =>
    Effect.gen(function* () {
      for (const { isError, shown } of [
        { isError: false, shown: 0 },
        { isError: true, shown: 1 },
      ]) {
        const s = yield* HtmlScene.make(InspectorHost, {
          name: "hand_command",
          args: { command: "ls beds" },
          output: "north\nsouth\n[exit code 0]",
          isError,
        });

        s.expect(Locator.attr("data-slot", "terminal-output"))
          .toHaveText("north south")
          .expect(Locator.attr("data-slot", "exit-code"))
          .toHaveCount(shown);
      }
    })
  );

  it.effect("shows an edit as a diff with its line counts", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorHost, {
        name: "edit_file",
        args: { path: "beds.md", oldText: "south", newText: "west\nnorth" },
        output: "Edited beds.md",
        isError: false,
      });

      s.expect(Locator.attr("data-diff", "added"))
        .toExist()
        .expect(Locator.attr("data-diff", "removed"))
        .toExist()
        .expect(Locator.attr("data-slot", "diff-stat"))
        .toHaveText("+2−1");
    })
  );
});
