import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
} from "../src/features/thread/ApprovalCard.ts";
import { ThreadRequestsNoDeps } from "../src/features/thread/ThreadRequests.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  approvalLine,
  approvalOf,
  detailOf,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const PARENT = ThreadId.make("thread-parent");

const asChild = threadRecord({
  lineage: Option.some({
    parentThreadId: PARENT,
    rootThreadId: PARENT,
    relation: "subagent",
  }),
});

const questionOf = (id: string, fields: Partial<RequestedApproval>) =>
  approvalLine(
    id,
    approvalOf(
      {
        _tag: "question",
        question: "Which bed gets the tomatoes?",
        options: ["North", "South"],
      },
      {
        parentThreadId: Option.some(PARENT),
        rootThreadId: PARENT,
        ...fields,
      }
    )
  );

const heldByParent = questionOf("approval-held", { route: "parent" });

const button = (name: string) => HtmlLocator.role("button", { name });

const answerField = HtmlLocator.role("textbox", { name: "Your answer" });

const halfScreenScroller = Locator.and(
  Locator.className("max-h-[50dvh]"),
  Locator.className("overflow-y-auto")
);

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const placedCards = (root: Locator.Node): ReadonlyArray<unknown> =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") &&
    node.component === ApprovalCardNoDeps
      ? [node.props]
      : []
  );

const cardProps = (line: typeof heldByParent) => ({
  threadId: line.approval.threadId,
  approvalId: line.approvalId,
  approval: line.approval,
});

describe("a question a subagent's parent holds", () => {
  it.effect(
    "shows in the subagent's own thread until it is answered or escalated",
    () =>
      Effect.gen(function* () {
        const escalated = questionOf("approval-escalated", {
          route: "user",
          escalation: Option.some("timed_out"),
        });
        const answered = questionOf("approval-answered", {
          route: "parent",
          status: "answered",
        });
        const gateForParent = approvalLine(
          "approval-gate",
          approvalOf(
            { _tag: "tool_gate", toolName: "bash", summary: "Run the tests" },
            { route: "parent", parentThreadId: Option.some(PARENT) }
          )
        );
        const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
          threadId: THREAD,
        });

        s.loaded(
          "detail",
          detailOf(asChild, {
            approvals: [escalated, heldByParent, answered, gateForParent],
          })
        );

        assert.deepStrictEqual(placedCards(s.root), [cardProps(heldByParent)]);

        s.loaded(
          "detail",
          detailOf(asChild, {
            approvals: [
              questionOf("approval-held", {
                route: "parent",
                status: "answered",
              }),
            ],
          })
        );

        assert.deepStrictEqual(placedCards(s.root), []);
      })
  );

  it.effect(
    "scrolls inside a region at most half the screen tall, so a long question leaves the composer in reach",
    () =>
      Effect.gen(function* () {
        const long = questionOf("approval-long", {
          route: "parent",
          payload: {
            _tag: "question",
            question: "Which bed? ".repeat(372),
            options: ["North", "South"],
          },
        });
        const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
          threadId: THREAD,
        });

        s.loaded("detail", detailOf(asChild, { approvals: [long] }));

        assert.deepStrictEqual(
          Locator.all(s.root, halfScreenScroller).flatMap(placedCards),
          [cardProps(long)]
        );
      })
  );

  it.effect(
    "is headed 'Asked its parent' and answered by the user with AnswerApproval",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(
          ApprovalCardNoDeps,
          cardProps(heldByParent)
        );

        card
          .expect(HtmlLocator.role("heading", { name: "Asked its parent" }))
          .toExist()
          .expect(HtmlLocator.role("heading", { name: "A question for you" }))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "chip"))
          .toHaveText("With its parent")
          .type(answerField, "The south bed")
          .click(button("Answer"))
          .expectExact(CairnUi.AnswerApproval);

        assert.deepStrictEqual(card.pending[0]?.command.args, {
          input: {
            approvalId: heldByParent.approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "The south bed",
            },
            decider: Option.none(),
          },
        });

        card.resolve(CairnUi.AnswerApproval, RECEIPT).emitted(
          ApprovalCardEvents.Answered({
            approvalId: heldByParent.approvalId,
          })
        );
      })
  );

  it.effect("keeps the user's own question headed as theirs", () =>
    Effect.gen(function* () {
      const card = yield* HtmlScene.make(
        ApprovalCardNoDeps,
        cardProps(questionOf("approval-mine", { route: "user" }))
      );

      card
        .expect(HtmlLocator.role("heading", { name: "A question for you" }))
        .toExist()
        .expect(Locator.attr("data-slot", "chip"))
        .toHaveText("Needs you");
    })
  );
});
