import { CriterionId } from "@cairn/domain/Ids";
import { ModelSpec } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ApprovalCardNoDeps } from "../src/features/thread/ApprovalCard.ts";
import { approvalLine, approvalOf, THREAD } from "./Fixtures.ts";

const proposal = approvalLine(
  "tool.t1",
  approvalOf({
    _tag: "goal_criteria",
    objective: "Ship the release",
    criteria: [
      {
        id: CriterionId.make("tests"),
        text: "The test suite passes.",
        judge: { _tag: "user" },
      },
      {
        id: CriterionId.make("notes"),
        text: "The release notes name every change.",
        judge: {
          _tag: "model",
          spec: Option.some(ModelSpec.make("opencode-go/judge-1")),
          rubric: "The notes list each merged change.",
        },
      },
      {
        id: CriterionId.make("docs"),
        text: "The docs say what changed.",
        judge: {
          _tag: "model",
          spec: Option.none(),
          rubric: "The docs page names the release.",
        },
      },
      {
        id: CriterionId.make("build"),
        text: "The build passes.",
        judge: {
          _tag: "command",
          argv: ["pnpm", "--filter", "web", "build", "--mode", "two words"],
          expectExit: 0,
          timeoutSec: 900,
        },
      },
    ],
  })
);

const criteriaList = HtmlLocator.role("list", { name: "Criteria" });

const linesOf = (item: Locator.Node): ReadonlyArray<string> =>
  Locator.elements(item)
    .filter((node) => Locator.elements(node).length === 1)
    .map((node) => Locator.textOf(node).trim())
    .filter((text) => text !== "");

describe("The goal card", () => {
  it.effect(
    "names each criterion's judge as the goal panel does, and shows what a model or command judge runs before the user accepts",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, {
          threadId: THREAD,
          approvalId: proposal.approvalId,
          approval: proposal.approval,
        });

        card.keepPending("goal");

        expect(
          Locator.all(
            card.root,
            Locator.inside(criteriaList, Locator.tag("li"))
          ).map(linesOf)
        ).toStrictEqual([
          ["user judge", "The test suite passes."],
          [
            "model judge",
            "The release notes name every change.",
            "Judge model",
            "opencode-go/judge-1",
            "Rubric",
            "The notes list each merged change.",
          ],
          [
            "model judge",
            "The docs say what changed.",
            "Judge model",
            "The judge model in Settings",
            "Rubric",
            "The docs page names the release.",
          ],
          [
            "command judge",
            "The build passes.",
            "Command",
            'pnpm --filter web build --mode "two words"',
            "Met when it exits with",
            "0",
            "Time limit",
            "900 seconds",
          ],
        ]);
      })
  );
});
