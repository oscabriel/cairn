import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
} from "../src/features/thread/ApprovalCard.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import type { ExecutorStatus } from "../src/queries/BrainWire.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  brainSettings,
  RECEIPT,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

const allowedTools = HtmlLocator.role("region", { name: "Allowed tools" });

const NOT_LINKED: ExecutorStatus = {
  status: "unlinked",
  toolCount: Option.none(),
  baseUrl: Option.none(),
};

const openSettings = (alwaysAllowedTools: ReadonlyArray<string>) =>
  Effect.map(
    HtmlScene.make(SettingsPageNoDeps, {
      brainId: BRAIN_A,
      brainUrl: "https://attic.example",
      brainName: "Attic",
      clientSettings: DEFAULT_SETTINGS,
    }),
    (s) =>
      s
        .loaded("settings", viewOf(brainSettings({ alwaysAllowedTools })))
        .loaded("executor", NOT_LINKED)
  );

describe("Always allow", () => {
  it.effect("answers a tool approval with Always allow", () =>
    Effect.gen(function* () {
      const gate = approvalLine(
        "approval-gate",
        approvalOf({
          _tag: "tool_gate",
          toolName: "bash",
          summary: "Run the test suite",
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: gate.approvalId,
        approval: gate.approval,
      });

      s.expect(button("Decline"))
        .toExist()
        .expect(button("Allow for this thread"))
        .toExist()
        .expect(button("Allow once"))
        .toExist()
        .click(button("Always allow"))
        .expectExact(CairnUi.AnswerToolApproval);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          approvalId: gate.approvalId,
          threadId: THREAD,
          decision: "accept_always",
          note: Option.none(),
          decider: Option.none(),
        },
      });

      s.resolve(CairnUi.AnswerToolApproval, RECEIPT).emitted(
        ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
      );
    })
  );

  it.effect("offers a workflow's approve step only once or a decline", () =>
    Effect.gen(function* () {
      const step = approvalLine(
        "approval-step",
        approvalOf({
          _tag: "tool_gate",
          toolName: "approve",
          summary: "Ship the release",
        })
      );
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: step.approvalId,
        approval: step.approval,
      });

      s.expect(button("Decline"))
        .toExist()
        .expect(button("Allow once"))
        .toExist()
        .expect(button("Always allow"))
        .toBeAbsent()
        .expect(button("Allow for this thread"))
        .toBeAbsent();
    })
  );

  it.effect("lists the always allowed tools in Settings and removes one", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(["bash", "write_file"]);

      s.expect(allowedTools)
        .toExist()
        .expect(Locator.attr("data-slot", "always-allowed-tool"))
        .toHaveCount(2)
        .click(button("Remove bash"))
        .expectExact(CairnUi.RemoveAlwaysAllowedTool);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { tool: "bash" },
      });

      s.resolve(CairnUi.RemoveAlwaysAllowedTool, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText(
          "Removed bash. Threads launched from now on follow their mode for it."
        )
        .loaded("settings", viewOf(brainSettings({ alwaysAllowedTools: [] })))
        .expect(Locator.attr("data-slot", "always-allowed-tool"))
        .toHaveCount(0)
        .expect(allowedTools)
        .toHaveText(/No tools yet/u);
    })
  );
});
