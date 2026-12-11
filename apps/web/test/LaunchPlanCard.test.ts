import { WorkflowId } from "@cairn/domain/Ids";
import { ModelSpec, ScriptHash, Title } from "@cairn/domain/Types";
import type { CallSite, LaunchPlan } from "@cairn/domain/Types";
import { describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ApprovalCardNoDeps } from "../src/features/thread/ApprovalCard.ts";
import { approvalLine, approvalOf, NO_BUDGET, THREAD } from "./Fixtures.ts";

const FAUX = ModelSpec.make("faux/faux-1");

const site = (rest: Partial<CallSite>): CallSite => ({
  line: 4,
  column: 12,
  model: Option.some(FAUX),
  label: "Survey",
  phase: Option.some(Title.make("Look")),
  schemaName: Option.none(),
  write: false,
  maxCount: Option.some(3),
  ...rest,
});

const PLAN: LaunchPlan = {
  name: "Beds",
  description: "Survey every bed, then check each survey.",
  callSites: [
    site({}),
    site({
      line: 5,
      column: 15,
      label: "Check",
      phase: Option.none(),
      write: true,
      maxCount: Option.none(),
    }),
    site({
      line: 7,
      column: 3,
      model: Option.some(ModelSpec.make("faux/faux-9")),
      label: "Judge",
      phase: Option.none(),
      maxCount: Option.some(1),
    }),
  ],
  unbounded: false,
  estimate: { tokensLow: 600_000, tokensHigh: 6_000_000 },
  nodeCap: 10,
  models: [{ spec: FAUX, write: true }],
  args: Option.some({ beds: ["north", "south", "east"] }),
};

const launchWith = (plan: Option.Option<LaunchPlan>) => {
  const line = approvalLine(
    "approval-plan",
    approvalOf({
      _tag: "workflow_launch",
      workflowId: WorkflowId.make("workflow-plan"),
      scriptHash: ScriptHash.make("sha-plan"),
      nodeCount: 6,
      budget: NO_BUDGET,
      plan,
    })
  );

  return {
    threadId: THREAD,
    approvalId: line.approvalId,
    approval: line.approval,
  };
};

describe("the launch card", () => {
  it.effect(
    "shows the dry run's workflow name, node count, estimate, what Go covers, call sites (one outside Go) and folded args",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ApprovalCardNoDeps,
          launchWith(Option.some(PLAN))
        );

        s.expect(HtmlLocator.role("group", { name: "Launch a workflow?" }))
          .toExist()
          .expect(Locator.text("Survey every bed, then check each survey."))
          .toExist()
          .expect(Locator.text("Beds", { exact: true }))
          .toExist()
          .expect(Locator.text("6", { exact: true }))
          .toExist()
          .expect(Locator.text("Cost unknown; about 600k to 6M tokens"))
          .toExist()
          .expect(Locator.text("Up to 10 nodes on faux/faux-1 (may write)"))
          .toExist()
          .expect(HtmlLocator.role("listitem"))
          .toHaveCount(3)
          .expect(
            Locator.text(
              "line 4:12 · faux/faux-1 · Look · reads only · up to 3 times"
            )
          )
          .toExist()
          .expect(
            Locator.text(
              "line 5:15 · faux/faux-1 · may write · as often as the data asks"
            )
          )
          .toExist()
          .expect(
            Locator.text(
              "line 7:3 · faux/faux-9 · not covered by Go; asks on its own card · once"
            )
          )
          .toExist()
          .expect(Locator.attr("data-slot", "launch-args"))
          .toExist()
          .expect(Locator.text('"north"'))
          .toExist();
      })
  );

  it.effect(
    "keeps the bare numbers for a launch asked before the dry run",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ApprovalCardNoDeps,
          launchWith(Option.none())
        );

        s.expect(Locator.text("sha-plan", { exact: true }))
          .toExist()
          .expect(Locator.attr("data-slot", "call-sites"))
          .toBeAbsent()
          .expect(Locator.text("Go covers"))
          .toBeAbsent();
      })
  );
});
