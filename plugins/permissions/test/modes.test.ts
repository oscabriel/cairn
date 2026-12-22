import assert from "node:assert/strict";
import { it } from "node:test";

import { actionOf, verdictOf } from "../modes.ts";

it("treats a tool it does not know as a command", () => {
  assert.equal(actionOf("pi__mcp__someone__send_email"), "act");
  assert.equal(actionOf("read_everything"), "act");
  assert.equal(actionOf("pi__terminals__config_and_run"), "act");
});

const verdicts = (tool: string) =>
  (
    ["full-access", "auto-accept-edits", "supervised", "read-only"] as const
  ).map((mode) => verdictOf(mode, tool));

it("asks, allows or refuses by mode", () => {
  assert.deepEqual(verdicts("read"), ["allow", "allow", "allow", "allow"]);
  assert.deepEqual(verdicts("write"), ["allow", "allow", "ask", "refuse"]);
  assert.deepEqual(verdicts("bash"), ["allow", "ask", "ask", "refuse"]);
});
