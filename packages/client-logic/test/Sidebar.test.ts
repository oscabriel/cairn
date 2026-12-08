import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { managedGroupsOf, resolveAdjacentThreadId } from "../src/Sidebar.ts";
import type { ThreadCategory } from "../src/ThreadState.ts";

const traversalIds = ["thread-1", "thread-2", "thread-3"];

const adjacent = (current: string | null, direction: "previous" | "next") =>
  Option.getOrNull(
    resolveAdjacentThreadId({
      threadIds: traversalIds,
      currentThreadId: Option.fromNullOr(current),
      direction,
    })
  );

describe(resolveAdjacentThreadId, () => {
  it("resolves neighbours in sidebar order", () => {
    assert.strictEqual(adjacent("thread-2", "previous"), "thread-1");
    assert.strictEqual(adjacent("thread-2", "next"), "thread-3");
    assert.strictEqual(adjacent(null, "next"), "thread-1");
    assert.strictEqual(adjacent(null, "previous"), "thread-3");
    assert.strictEqual(adjacent("thread-1", "previous"), null);
    assert.strictEqual(adjacent("missing", "next"), null);
  });
});

describe(managedGroupsOf, () => {
  it("lifts the rows that ask above the other live ones and folds the resting and failed ones", () => {
    const rows: ReadonlyArray<readonly [string, ThreadCategory]> = [
      ["new-working", "active"],
      ["new-done", "resting"],
      ["held", "held"],
      ["asking", "waiting-on-you"],
      ["failed", "failed"],
      ["old-asking", "waiting-on-you"],
      ["old-idle", "resting"],
    ];

    const groups = managedGroupsOf(rows, ([, category]) => category);

    assert.deepStrictEqual(
      {
        live: groups.live.map(([name]) => name),
        resting: groups.resting.map(([name]) => name),
      },
      {
        live: ["asking", "old-asking", "new-working", "held"],
        resting: ["new-done", "failed", "old-idle"],
      }
    );
  });
});
