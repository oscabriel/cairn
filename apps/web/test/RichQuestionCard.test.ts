import type { ApprovalPayload, RichQuestion } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
  UNBLOCKED_HINT,
} from "../src/features/thread/ApprovalCard.ts";
import { toolSummary } from "../src/features/thread/ToolPresentation.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { approvalLine, approvalOf, RECEIPT } from "./Fixtures.ts";

const TARGETS: RichQuestion = {
  header: "Targets",
  question: "Where should the release go?",
  options: [
    { label: "Web", description: "The app at code.example" },
    { label: "CLI", description: "" },
    { label: "Docs", description: "" },
  ],
  multiSelect: true,
  allowCustom: false,
};

const WHEN: RichQuestion = {
  header: "When",
  question: "When should it ship?",
  options: [
    { label: "Friday", description: "" },
    { label: "Next week", description: "" },
  ],
  multiSelect: false,
  allowCustom: true,
};

const BRANCH: RichQuestion = {
  header: "Branch",
  question: "Which branch should it go out from?",
  options: [
    { label: "main", description: "What is merged today" },
    { label: "release", description: "" },
  ],
  multiSelect: false,
  allowCustom: false,
};

const payloadOf = (blocking: boolean): ApprovalPayload => ({
  _tag: "question",
  question: "How should the release go?",
  options: [],
  reasonFor: [],
  questions: Option.some([TARGETS, WHEN, BRANCH]),
  blocking,
});

const propsOf = (blocking: boolean) => {
  const asked = approvalLine("approval-rich", approvalOf(payloadOf(blocking)));

  return {
    threadId: asked.approval.threadId,
    approvalId: asked.approvalId,
    approval: asked.approval,
  };
};

const props = propsOf(true);

const button = (name: string) => HtmlLocator.role("button", { name });

const checkbox = (name: string) => HtmlLocator.role("checkbox", { name });

const radio = (name: string) => HtmlLocator.role("radio", { name });

const ownWords = HtmlLocator.role("textbox", {
  name: "When, in your own words",
});

describe("a question card with several questions", () => {
  it.effect(
    "shows each question with its choices, and sends every label picked in a multi-select",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

        card
          .expect(HtmlLocator.role("group", { name: "Targets" }))
          .toExist()
          .expect(HtmlLocator.role("group", { name: "When" }))
          .toExist()
          .expect(HtmlLocator.role("group", { name: "Branch" }))
          .toExist()
          .expect(Locator.text("The app at code.example"))
          .toExist()
          .expect(button("Send answers"))
          .toHaveAttribute("aria-disabled", "true")
          .click(checkbox("Docs"))
          .click(checkbox("Web"))
          .click(checkbox("CLI"))
          .click(checkbox("Docs"))
          .expect(checkbox("Web"))
          .toHaveAttribute("aria-checked", "true")
          .expect(checkbox("Docs"))
          .toHaveAttribute("aria-checked", "false")
          .click(radio("Friday"))
          .click(radio("release"))
          .click(radio("main"))
          .expect(radio("release"))
          .toHaveAttribute("aria-checked", "false")
          .click(button("Send answers"))
          .expectExact(CairnUi.AnswerApproval);

        assert.deepStrictEqual(card.pending[0]?.command.args, {
          input: {
            approvalId: props.approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "Targets: Web, CLI\nWhen: Friday\nBranch: main",
              reason: Option.none(),
              answers: Option.some([
                { picked: ["Web", "CLI"], custom: Option.none() },
                { picked: ["Friday"], custom: Option.none() },
                { picked: ["main"], custom: Option.none() },
              ]),
            },
            decider: Option.none(),
          },
        });

        card
          .resolve(CairnUi.AnswerApproval, RECEIPT)
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: props.approvalId })
          );
      })
  );

  it.effect(
    "sends an answer in the user's own words in place of a single choice",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

        card
          .click(checkbox("CLI"))
          .click(radio("Next week"))
          .type(ownWords, "  After the freeze  ")
          .expect(radio("Next week"))
          .toHaveAttribute("aria-checked", "false")
          .click(radio("main"))
          .click(button("Send answers"))
          .expectExact(CairnUi.AnswerApproval);

        assert.deepStrictEqual(card.pending[0]?.command.args, {
          input: {
            approvalId: props.approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "Targets: CLI\nWhen: After the freeze\nBranch: main",
              reason: Option.none(),
              answers: Option.some([
                { picked: ["CLI"], custom: Option.none() },
                { picked: [], custom: Option.some("After the freeze") },
                { picked: ["main"], custom: Option.none() },
              ]),
            },
            decider: Option.none(),
          },
        });

        card
          .resolve(CairnUi.AnswerApproval, RECEIPT)
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: props.approvalId })
          );
      })
  );

  it.effect("sends nothing until every question has an answer", () =>
    Effect.gen(function* () {
      const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

      card
        .click(checkbox("Web"))
        .click(radio("main"))
        .expect(button("Send answers"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Send answers"))
        .expectIgnored()
        .expect(Locator.text(UNBLOCKED_HINT))
        .toBeAbsent();

      assert.deepStrictEqual(card.pending, []);
    })
  );

  it.effect("declines with the reason the user wrote", () =>
    Effect.gen(function* () {
      const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

      card
        .type(
          HtmlLocator.role("textbox", {
            name: "Reason, if you decline (optional)",
          }),
          "Not this week"
        )
        .click(button("Decline"))
        .expectExact(CairnUi.AnswerApproval);

      assert.deepStrictEqual(card.pending[0]?.command.args, {
        input: {
          approvalId: props.approvalId,
          answer: {
            _tag: "question",
            decision: "decline",
            text: "Not this week",
            reason: Option.none(),
            answers: Option.none(),
          },
          decider: Option.none(),
        },
      });

      card
        .resolve(CairnUi.AnswerApproval, RECEIPT)
        .emitted(ApprovalCardEvents.Answered({ approvalId: props.approvalId }));
    })
  );

  it.effect(
    "says the agent keeps working on a question that does not block",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, propsOf(false));

        card.expect(Locator.text(UNBLOCKED_HINT)).toExist();
      })
  );
});

describe("the ask_user row in the transcript", () => {
  it("shows the question while it waits and the answer once given", () => {
    const args = { question: "Which branch should it go out from?" };

    assert.strictEqual(
      toolSummary("ask_user", args, Option.none(), true),
      "Asking you: Which branch should it go out from?"
    );
    assert.strictEqual(
      toolSummary(
        "ask_user",
        args,
        Option.some({
          text: "The user answered: Ship from main.",
          isError: false,
          delegation: Option.some({
            _tag: "AskUser",
            details: {
              approvalId: props.approvalId,
              status: "answered",
              answer: Option.some("Ship from main."),
            },
          }),
        }),
        false
      ),
      'Asked you: Which branch should it go out from? · you answered "Ship from main."'
    );
    assert.strictEqual(
      toolSummary(
        "ask_user",
        args,
        Option.some({
          text: "",
          isError: false,
          delegation: Option.some({
            _tag: "AskUser",
            details: {
              approvalId: props.approvalId,
              status: "asked",
              answer: Option.none(),
            },
          }),
        }),
        false
      ),
      "Asked you: Which branch should it go out from? · not waiting for the answer"
    );
  });
});
