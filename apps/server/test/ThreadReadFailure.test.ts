import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { settleVerdict } from "../src/routes/ThreadAccess.ts";
import type { ThreadVerdict } from "../src/routes/ThreadAccess.ts";
import { testLimit } from "./TestKit.ts";

class ReadFailed extends Schema.TaggedError<ReadFailed>()("ReadFailed", {}) {}

const READ_LIMIT = testLimit(5000);

const answers = (verdict: ThreadVerdict) => Effect.succeed(verdict);

const fails = Effect.fail(new ReadFailed());

describe("a thread route whose domain read fails", () => {
  it.effect(
    "answers unread, not missing, when the aggregate cannot be read",
    () =>
      Effect.gen(function* () {
        expect(yield* settleVerdict(answers("missing"), fails)).toBe("unread");
        expect(yield* settleVerdict(fails, fails)).toBe("unread");
      }),
    READ_LIMIT
  );

  it.effect(
    "falls back to the aggregate when only the view cannot be read",
    () =>
      Effect.gen(function* () {
        expect(yield* settleVerdict(fails, answers("allowed"))).toBe("allowed");
        expect(yield* settleVerdict(fails, answers("missing"))).toBe("missing");
      }),
    READ_LIMIT
  );

  it.effect(
    "keeps missing for a thread both reads say is absent",
    () =>
      Effect.gen(function* () {
        expect(
          yield* settleVerdict(answers("missing"), answers("missing"))
        ).toBe("missing");
        expect(
          yield* settleVerdict(answers("forbidden"), answers("missing"))
        ).toBe("forbidden");
      }),
    READ_LIMIT
  );
});
