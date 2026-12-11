import { describe, expect, it } from "@effect/vitest";

import { TITLE_DIGEST_MAX, titleSourceOf } from "../src/ports/TitlePortLive.ts";
import type { TitleLine } from "../src/ports/TitlePortLive.ts";

const OPENING = "the spring garden beds need a seedling plan";

const LONG_FIRST: TitleLine = {
  speaker: "user",
  text: `${OPENING}\n${"Water the beds at dawn and mulch the paths. ".repeat(1400)}`,
};

const REPLY: TitleLine = { speaker: "assistant", text: "Here is a plan." };

describe("the text a thread's title is made from", () => {
  it("sends the title model at most the digest's length of a long first message", () => {
    const sent = titleSourceOf("first_message", LONG_FIRST, [
      LONG_FIRST,
      REPLY,
    ]);

    expect({
      firstLength: LONG_FIRST.text.length > 60_000,
      sentLength: sent.length,
      opens: sent.startsWith(OPENING),
    }).toStrictEqual({
      firstLength: true,
      sentLength: TITLE_DIGEST_MAX,
      opens: true,
    });
  });

  it("sends a short first message whole and a regenerated title the conversation", () => {
    const first: TitleLine = { speaker: "user", text: OPENING };

    expect({
      first: titleSourceOf("first_message", first, [first, REPLY]),
      conversation: titleSourceOf("conversation", first, [first, REPLY]),
    }).toStrictEqual({
      first: OPENING,
      conversation: `User: ${OPENING}\n\nAssistant: Here is a plan.`,
    });
  });
});
