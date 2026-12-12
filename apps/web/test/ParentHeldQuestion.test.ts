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
import { deriveTimelineRows } from "../src/features/thread/TranscriptModel.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { NO_LIVE_TEXT } from "../src/queries/TranscriptState.ts";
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
        reasonFor: [],
        questions: Option.none(),
        blocking: true,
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

const pendingRows = (approvals: ReadonlyArray<typeof heldByParent>) =>
  deriveTimelineRows([], {
    phase: "idle",
    runStartedAtMs: Option.none(),
    live: NO_LIVE_TEXT,
    approvals,
    children: [],
    visibility: "showAll",
    expandedTurns: new Set(),
    expandedGroups: new Set(),
    expandAll: false,
    outbox: [],
  }).flatMap((row) => (row._tag === "Approval" ? [cardProps(row.line)] : []));

describe("a question a subagent's parent holds", () => {
  it.effect(
    "shows in the subagent's own transcript, not above it, until it is answered",
    () =>
      Effect.gen(function* () {
        const escalated = questionOf("approval-held", {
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
            approvals: [heldByParent, answered, gateForParent],
          })
        );

        assert.deepStrictEqual(placedCards(s.root), []);
        assert.deepStrictEqual(
          pendingRows([heldByParent, answered, gateForParent]),
          [cardProps(heldByParent)]
        );
        assert.deepStrictEqual(pendingRows([escalated, answered]), [
          cardProps(escalated),
        ]);
        assert.deepStrictEqual(
          pendingRows([
            questionOf("approval-held", {
              route: "parent",
              status: "answered",
            }),
          ]),
          []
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
              reason: Option.none(),
              answers: Option.none(),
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
