import { describe, expect, it } from "vitest";

import { plainTextOf } from "../src/features/thread/TranscriptRows.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";

const userItem = (content: string, data: TranscriptItem["data"]) =>
  ({
    offset: 0,
    entryId: 1,
    kind: "cairn.user",
    role: "user",
    from: "user",
    content: [{ role: "user", content }],
    data,
    truncated: false,
  }) satisfies TranscriptItem;

describe("transcript rows", () => {
  it("show what the user typed, not what a command expanded to", () => {
    expect(
      plainTextOf(
        userItem('<skill name="prune-roses">\nCut above a bud.\n</skill>', {
          from: "user",
          typed: "/skill:prune-roses",
        })
      )
    ).toBe("/skill:prune-roses");
    expect(plainTextOf(userItem("hello", { from: "user" }))).toBe("hello");
  });
});
