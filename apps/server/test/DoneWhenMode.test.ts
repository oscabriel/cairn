import type { PermissionMode } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import { heldByMode } from "../src/ports/DoneWhenPortLive.ts";

const inMode = (mode: PermissionMode) =>
  heldByMode(Option.some({ permissions: { mode, allow: [] } }));

describe("a done_when check and the subagent's permission mode", () => {
  it("runs only where a command does not ask first", () => {
    expect([
      inMode("full-access"),
      inMode("auto-accept-edits"),
      inMode("approval-required"),
      heldByMode(Option.none()),
    ]).toStrictEqual([
      Option.none(),
      Option.some({
        status: "not_run",
        detail: Option.some(
          "The subagent's permission mode asks before a command runs, so Cairn did not run the check."
        ),
      }),
      Option.some({
        status: "not_run",
        detail: Option.some(
          "The subagent's permission mode asks before a command runs, so Cairn did not run the check."
        ),
      }),
      Option.none(),
    ]);
  });

  it("does not run for a read-only subagent, which runs no commands", () => {
    expect(inMode("read-only")).toStrictEqual(
      Option.some({
        status: "not_run",
        detail: Option.some(
          "The subagent is read only and runs no commands, so Cairn did not run the check."
        ),
      })
    );
  });
});
