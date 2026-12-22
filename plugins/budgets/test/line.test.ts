import assert from "node:assert/strict";
import { it } from "node:test";

import { isReached, raisedLine, shareSpent } from "../line.ts";

const none = { dollars: null, tokens: null };

it("never reaches a line with no limit", () => {
  assert.equal(isReached({ dollars: 900, tokens: 9_000_000 }, none), false);
});

it("is as far along as its closest limit", () => {
  const line = { dollars: 10, tokens: 1000 };

  assert.equal(shareSpent({ dollars: 1, tokens: 900 }, line), 0.9);
  assert.equal(isReached({ dollars: 10, tokens: 1 }, line), true);
});

it("raises by one budget above what is spent, whichever is higher", () => {
  const budget = { dollars: 5, tokens: null };

  assert.deepEqual(raisedLine({ dollars: 5.2, tokens: 1 }, budget, budget), {
    dollars: 10.2,
    tokens: null,
  });

  assert.deepEqual(
    raisedLine(
      { dollars: 5, tokens: 1 },
      { dollars: 10, tokens: null },
      budget
    ),
    { dollars: 15, tokens: null }
  );
});
