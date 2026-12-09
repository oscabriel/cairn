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
  toolSummary,
} from "../src/features/thread/ToolPresentation.ts";
import type { WorkItem } from "../src/features/thread/TranscriptModel.ts";

const ESC = String.fromCodePoint(27);

const InspectorMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String },
});

const workItem = (
  name: string,
  args: Schema.Json,
  output: string,
  isError: boolean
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

const InspectorHost = Html.component({
  name: "InspectorHost",
  props: Schema.Struct({
    name: Schema.String,
    args: Schema.Json,
    output: Schema.String,
    isError: Schema.Boolean,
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
        workItem(h.props.name, h.props.args, h.props.output, h.props.isError),
        {
          copied: model.copied,
          onCopy: (key) => InspectorMessage.Copied({ key }),
        }
      )
    ),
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
