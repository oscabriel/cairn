import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import type { TranscriptItem } from "../src/transcript/TranscriptProjection.ts";
import {
  searchItems,
  searchTranscript,
} from "../src/transcript/TranscriptSearch.ts";
import {
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";

const itemAt = (
  offset: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"],
  data: TranscriptItem["data"] = null
): TranscriptItem => ({
  offset,
  entryId: offset + 100,
  kind: "message",
  role,
  from: null,
  content,
  data,
  truncated: false,
});

describe("finding text in a whole transcript", () => {
  it.effect(
    "counts matches in the user's and the assistant's text but not in tool arguments",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_find");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          toolTurn([["read", { path: "beans/north.md", note: "Beans" }]]),
          textTurn("Beans go along the north fence. More beans later."),
          textTurn("The tomatoes are staked."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "Where do the BEANS go?");

        const entries = yield* runTurn(
          pi,
          threadId,
          "req_2",
          "And the tomatoes?"
        );
        const found = searchTranscript(entries, "  beans ");

        assert.strictEqual(found.total, 3);
        assert.deepStrictEqual(
          found.matches.map(({ count }) => count),
          [1, 2]
        );
        assert.deepStrictEqual(
          found.matches.map(({ offset }) => entries[offset]?.kind),
          ["cairn.user", "pi.assistant"]
        );
        assert.deepStrictEqual(
          found.matches.map(({ entryId, offset }) => [
            entryId,
            entries[offset]?.id,
          ]),
          found.matches.map(({ entryId }) => [entryId, entryId])
        );
        assert.isFalse(found.truncated);
        assert.strictEqual(searchTranscript(entries, "north.md").total, 0);
        assert.strictEqual(searchTranscript(entries, "   ").total, 0);
      }).pipe(Effect.scoped)
  );

  it("gives the matching entries in transcript order and keeps the oldest past the limit", () => {
    const items = [
      itemAt(3, "user", "plant beans", { typed: "plant beans" }),
      itemAt(4, "tool_result", "beans.md: beans"),
      itemAt(5, "assistant", [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "beans beans" },
            { type: "text", text: "Beans planted." },
            { type: "toolCall", name: "read", arguments: { path: "beans" } },
          ],
        },
      ]),
      itemAt(7, "notice", null, { text: "Beans moved to the south bed" }),
      itemAt(9, "user", "", { text: "the bean row", typed: "bean rows" }),
    ];
    const found = searchItems(items, "Bean");

    assert.deepStrictEqual(
      found.matches.map(({ entryId, offset }) => [offset, entryId]),
      [
        [3, 103],
        [5, 105],
        [7, 107],
        [9, 109],
      ]
    );
    assert.strictEqual(found.total, 4);

    const limited = searchItems(items, "bean", 2);

    assert.deepStrictEqual(
      limited.matches.map(({ offset }) => offset),
      [3, 5]
    );
    assert.strictEqual(limited.total, 4);
    assert.isTrue(limited.truncated);
  });
});
