import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { answeredSummaryOf } from "../src/features/thread/AnsweredRequest.ts";
import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
  reasonHint,
} from "../src/features/thread/ApprovalCard.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { approvalLine, approvalOf, RECEIPT } from "./Fixtures.ts";

const asked = approvalLine(
  "approval-reason",
  approvalOf({
    _tag: "question",
    question: "Ship the release today?",
    options: ["Hold", "Ship"],
    reasonFor: ["Hold"],
    questions: Option.none(),
    blocking: true,
  })
);

const props = {
  threadId: asked.approval.threadId,
  approvalId: asked.approvalId,
  approval: asked.approval,
};

const button = (name: string) => HtmlLocator.role("button", { name });

const answerField = HtmlLocator.role("textbox", { name: "Your answer" });

describe("a question whose choice needs a reason", () => {
  it.effect(
    "holds that choice until a reason is written, then sends the reason with it",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

        card
          .expect(Locator.text(reasonHint(["Hold"])))
          .toExist()
          .expect(button("Hold"))
          .toHaveAttribute("aria-disabled", "true")
          .expect(button("Ship"))
          .toHaveAttribute("aria-disabled", false)
          .type(answerField, "  The changelog is not written  ")
          .expect(button("Hold"))
          .toHaveAttribute("aria-disabled", false)
          .click(button("Hold"))
          .expectExact(CairnUi.AnswerApproval);

        assert.deepStrictEqual(card.pending[0]?.command.args, {
          input: {
            approvalId: asked.approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "Hold",
              reason: Option.some("The changelog is not written"),
              answers: Option.none(),
            },
            decider: Option.none(),
          },
        });

        card
          .resolve(CairnUi.AnswerApproval, RECEIPT)
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: asked.approvalId })
          );
      })
  );

  it.effect("sends a choice that needs no reason without one", () =>
    Effect.gen(function* () {
      const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

      card
        .type(answerField, "Looks good")
        .click(button("Ship"))
        .expectExact(CairnUi.AnswerApproval);

      assert.deepStrictEqual(card.pending[0]?.command.args, {
        input: {
          approvalId: asked.approvalId,
          answer: {
            _tag: "question",
            decision: "answer",
            text: "Ship",
            reason: Option.none(),
            answers: Option.none(),
          },
          decider: Option.none(),
        },
      });

      card
        .resolve(CairnUi.AnswerApproval, RECEIPT)
        .emitted(ApprovalCardEvents.Answered({ approvalId: asked.approvalId }));
    })
  );

  it("shows the reason under the choice once it is answered", () => {
    const summary = answeredSummaryOf({
      ...asked.approval,
      status: "answered",
      answer: Option.some({
        _tag: "question",
        decision: "answer",
        text: "Hold",
        reason: Option.some("The changelog is not written"),
        answers: Option.none(),
      }),
      decider: Option.some({ _tag: "User", deviceId: Option.none() }),
    });

    assert.deepStrictEqual(
      { answer: summary.answer, note: summary.note },
      {
        answer: "Hold",
        note: Option.some("The changelog is not written"),
      }
    );
  });
});
