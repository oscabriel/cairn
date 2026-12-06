// Scene tests for the hold banner above an open thread: a thread waiting for a Claude slot says
// so, a spent plan window reads "Limited" with its reset, and a thread nothing holds shows nothing.
// The banner sends nothing.

import { shellRow } from "@cairn/client-logic/ShellRowTestKit";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";
import { Locator } from "effect/ui/testing";

import { formatDayTime } from "../settings/Time.ts";
import { holdBanner } from "./Hold.ts";
import { containing, runDrawn, sentBy } from "./ShellTestKit.ts";
import type { DrawnScene } from "./ShellTestKit.ts";

/** The banner for `thread`, drawn alone. */
const showing = (thread: ThreadShell, steps: (scene: DrawnScene) => void) => {
  runDrawn((h) => [holdBanner(h, Option.some(thread))], steps);
};

const hold = Locator.testId("thread-hold");

describe("the thread hold banner", () => {
  it("says a thread is waiting for a Claude slot", () => {
    showing(
      shellRow(1, { activity: "running", waitingFor: "claude_slot" }),
      (scene) => {
        scene.expect(hold).toHaveText(containing("waiting for a Claude slot"));

        assert.lengthOf(sentBy(scene), 0);
        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("reads Limited with the reset time for a spent plan window", () => {
    const resetsAt = DateTime.makeUnsafe("2026-10-22T15:00:00Z");

    showing(
      shellRow(1, {
        activity: "failed",
        lastErrorClass: Option.some("usage_limit"),
        usageLimitResetAt: Option.some(resetsAt),
      }),
      (scene) => {
        scene
          .expect(Locator.inside(hold, Locator.text("Limited")))
          .toExist()
          .expect(hold)
          .toHaveText(containing(`resets ${formatDayTime(resetsAt)}`));

        assert.lengthOf(sentBy(scene), 0);
        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("shows nothing for a thread that is not held", () => {
    showing(shellRow(1, {}), (scene) => {
      scene.expect(hold).toBeAbsent();

      assert.lengthOf(sentBy(scene), 0);
      assert.lengthOf(scene.pending, 0);
    });
  });
});
