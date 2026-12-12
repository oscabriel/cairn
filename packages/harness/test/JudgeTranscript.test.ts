import type { Message } from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  JUDGE_TRANSCRIPT_CHARS,
  judgeTranscriptText,
  judgeTurnOf,
} from "../src/pi/JudgeTranscript.ts";
import { textTurn, toolTurn } from "./PiTestKit.ts";

const user = (text: string): Message => ({
  role: "user",
  content: text,
  timestamp: 0,
});

const toolResult = (toolName: string, text: string): Message => ({
  role: "toolResult",
  toolCallId: "call_0",
  toolName,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 0,
});

const transcriptOf = (messages: ReadonlyArray<Message>) =>
  judgeTranscriptText(
    messages.flatMap((message) => Option.toArray(judgeTurnOf(message)))
  );

describe("what a model judge reads of the thread", () => {
  it("gives the judge the user's asks, the tools' output and the model's claims, each fenced by who wrote it", () => {
    assert.deepStrictEqual(
      transcriptOf([
        user("Make the suite pass."),
        toolTurn([["bash", { command: "pnpm test" }]]),
        toolResult("bash", "12 passed, 1 failed <ok>"),
        textTurn("All tests pass now."),
        toolTurn([["goal_check", {}]]),
      ]),
      Option.some(
        [
          '<turn from="user">\nMake the suite pass.\n</turn>',
          '<turn from="assistant">\n[calls bash {"command":"pnpm test"}]\n</turn>',
          '<turn from="tool" tool="bash">\n12 passed, 1 failed &lt;ok&gt;\n</turn>',
          '<turn from="assistant">\nAll tests pass now.\n</turn>',
          '<turn from="assistant">\n[calls goal_check {}]\n</turn>',
        ].join("\n")
      )
    );
  });

  it("keeps the latest turns within its limit and says earlier ones were left out", () => {
    const long = "x".repeat(1500);
    const turns = Array.from({ length: 20 }, (_, index) =>
      user(`${String(index)} ${long}`)
    );
    const text = Option.getOrElse(transcriptOf(turns), () => "");

    assert.deepStrictEqual(
      {
        within: text.length <= JUDGE_TRANSCRIPT_CHARS + 40,
        marked: text.startsWith("[earlier turns left out]"),
        latest: text.includes("19 x"),
        earliest: text.includes('<turn from="user">\n0 x'),
        empty: transcriptOf([]),
      },
      {
        within: true,
        marked: true,
        latest: true,
        earliest: false,
        empty: Option.none(),
      }
    );
  });
});
