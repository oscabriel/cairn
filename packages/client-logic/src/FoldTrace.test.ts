import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { foldTrace } from "./FoldTrace.ts";
import type { ToolAction, WorkEntry } from "./TimelineEntries.ts";

/** A call named `tool` that ran from `from` to `to` (ms), or is unfinished when `to` is absent. */
const call = (
  tool: string,
  action: ToolAction,
  from: number,
  to?: number,
  kind: WorkEntry["kind"] = "tool"
): WorkEntry => ({
  id: `tool:${tool}:${String(from)}`,
  kind,
  turnId: "turn-1",
  createdAt: from,
  completedAt: Option.fromUndefinedOr(to),
  status: "completed",
  toolName: kind === "tool" ? Option.some(tool) : Option.none(),
  action,
  command: Option.none(),
  changedFiles: [],
  readPaths: [],
  detail: Option.none(),
  output: Option.none(),
  source: Option.none(),
  nestedCalls: [],
});

describe("FoldTrace", () => {
  it("draws one segment per timed call, in the turn's order, as long as the call ran", () => {
    assert.deepStrictEqual(
      foldTrace([
        call("read", "read", 0, 4000),
        call("edit", "edit", 4000, 35_000),
        call("bash", "command", 35_000, 106_000),
        call("subagent_spawn", "other", 106_000, 107_500),
      ]),
      [
        { kind: "read", ms: 4000 },
        { kind: "edit", ms: 31_000 },
        { kind: "command", ms: 71_000 },
        { kind: "agent", ms: 1500 },
      ]
    );
  });

  it("leaves out what the tally leaves out: thoughts, errors and compactions", () => {
    assert.deepStrictEqual(
      foldTrace([
        call("read", "read", 0, 1000),
        call("thought", "other", 1000, 9000, "reasoning"),
        call("error", "other", 9000, 9500, "error"),
        call("edit", "edit", 9500, 12_000),
      ]),
      [
        { kind: "read", ms: 1000 },
        { kind: "edit", ms: 2500 },
      ]
    );
  });

  it("leaves out a call whose length is not known", () => {
    assert.deepStrictEqual(
      foldTrace([
        call("read", "read", 0, 1000),
        call("bash", "command", 1000),
        call("edit", "edit", 5000, 4000),
        call("write", "edit", 5000, 8000),
      ]),
      [
        { kind: "read", ms: 1000 },
        { kind: "edit", ms: 3000 },
      ]
    );
  });

  it("is empty for fewer than two timed calls: one segment says nothing the label does not", () => {
    assert.deepStrictEqual(foldTrace([]), []);
    assert.deepStrictEqual(foldTrace([call("bash", "command", 0, 9000)]), []);
    assert.deepStrictEqual(
      foldTrace([call("bash", "command", 0, 9000), call("read", "read", 9000)]),
      []
    );
  });

  it("is empty when no call took any time: a bar of equal slivers would claim a shape", () => {
    assert.deepStrictEqual(
      foldTrace([call("read", "read", 5, 5), call("edit", "edit", 5, 5)]),
      []
    );
  });
});
