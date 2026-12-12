import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import {
  Approval,
  AnswerApproval,
  ApprovalAnswered,
  InvalidDecision,
} from "../src/aggregates/Approval.ts";
import { CurrentActor } from "../src/Auth.ts";
import {
  ApprovalAnswer,
  ApprovalPayload,
  richAnswerText,
} from "../src/Types.ts";
import type {
  Decider,
  QuestionAnswer,
  RichAnswer,
  RichQuestion,
} from "../src/Types.ts";
import {
  A1,
  approvalRequestedBy,
  DEVICE,
  deviceActor,
  requestApproval,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const a1 = Approval.ref(A1);

const SCOPE: RichQuestion = {
  header: "Scope",
  question: "Which parts should the rewrite cover?",
  options: [
    { label: "API", description: "The HTTP routes only" },
    { label: "Docs", description: "" },
    { label: "CLI", description: "The cairn command" },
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

const richPayload = (blocking: boolean): ApprovalPayload => ({
  _tag: "question",
  question: "How should the rewrite go?",
  options: [],
  reasonFor: [],
  questions: Option.some([SCOPE, WHEN]),
  blocking,
});

const PICKED: ReadonlyArray<RichAnswer> = [
  { picked: ["API", "CLI"], custom: Option.none() },
  { picked: [], custom: Option.some("After the freeze") },
];

const answeredRich = (answers: ReadonlyArray<RichAnswer>): QuestionAnswer => ({
  _tag: "question",
  decision: "answer",
  text: richAnswerText([SCOPE, WHEN], answers),
  reason: Option.none(),
  answers: Option.some(answers),
});

const decodePayload = Schema.decodeUnknownSync(ApprovalPayload);
const encodePayload = Schema.encodeSync(ApprovalPayload);
const decodeAnswer = Schema.decodeUnknownSync(ApprovalAnswer);
const encodeAnswer = Schema.encodeSync(ApprovalAnswer);

describe("rich questions", () => {
  it("round-trips a structured question and its answers through storage", () => {
    const payload = richPayload(false);
    const answer = answeredRich(PICKED);

    expect(decodePayload(encodePayload(payload))).toStrictEqual(payload);
    expect(decodeAnswer(encodeAnswer(answer))).toStrictEqual(answer);
    expect(richAnswerText([SCOPE, WHEN], PICKED)).toBe(
      "Scope: API, CLI\nWhen: After the freeze"
    );
  });

  it("reads a question and an answer stored before questions had parts", () => {
    expect(
      decodePayload({
        _tag: "question",
        question: "Which one?",
        options: ["left", "right"],
      })
    ).toStrictEqual({
      _tag: "question",
      question: "Which one?",
      options: ["left", "right"],
      reasonFor: [],
      questions: Option.none(),
      blocking: true,
    });
    expect(
      decodeAnswer({ _tag: "question", decision: "answer", text: "left" })
    ).toStrictEqual({
      _tag: "question",
      decision: "answer",
      text: "left",
      reason: Option.none(),
      answers: Option.none(),
    });
  });

  it.effect(
    "takes answers that fit every question and refuses ones that do not",
    () => {
      const { story } = cairnStory();
      const requested = approvalRequestedBy(
        requestApproval(A1, T1, richPayload(true))
      );
      const twoForOne: ReadonlyArray<RichAnswer> = [
        PICKED[0] ?? { picked: [], custom: Option.none() },
        { picked: ["Friday", "Next week"], custom: Option.none() },
      ];
      const misfit = Story.rejected(
        new InvalidDecision({ approvalId: A1, reason: "answers_misfit" })
      );

      return story(
        asDevice,
        Story.given(a1, requested),
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: answeredRich(twoForOne),
            decider: Option.none(),
          })
        ),
        misfit,
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: { ...answeredRich(PICKED), text: "Scope: API" },
            decider: Option.none(),
          })
        ),
        misfit,
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: answeredRich(PICKED.slice(0, 1)),
            decider: Option.none(),
          })
        ),
        misfit,
        committed(a1),
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: answeredRich(PICKED),
            decider: Option.none(),
          })
        ),
        committed(
          a1,
          new ApprovalAnswered({
            threadId: T1,
            kind: "question",
            answer: answeredRich(PICKED),
            decider: userDecider,
          })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "delivers the answer to a question asked without blocking as a note that wakes the thread",
    () =>
      Effect.gen(function* () {
        const unblocked = cairnStory();
        const blocking = cairnStory();

        for (const [run, payload] of [
          [unblocked, richPayload(false)],
          [blocking, richPayload(true)],
        ] as const) {
          yield* run
            .story(
              asDevice,
              Story.given(
                a1,
                approvalRequestedBy(requestApproval(A1, T1, payload))
              ),
              Story.when(
                new AnswerApproval({
                  approvalId: A1,
                  answer: answeredRich(PICKED),
                  decider: Option.none(),
                })
              ),
              committed(
                a1,
                new ApprovalAnswered({
                  threadId: T1,
                  kind: "question",
                  answer: answeredRich(PICKED),
                  decider: userDecider,
                })
              )
            )
            .pipe(withFrozenClock);
        }

        expect(
          unblocked.ports.callsOf("Note").map((call) => call.delivery)
        ).toStrictEqual([
          {
            threadId: T1,
            requestId: "Approval/a-1:2:note",
            note: {
              _tag: "QuestionAnswered",
              approvalId: A1,
              question: "How should the rewrite go?",
              decision: "answer",
              text: "Scope: API, CLI\nWhen: After the freeze",
              reason: Option.none(),
            },
            wake: true,
          },
        ]);
        expect(unblocked.ports.callsOf("Signal")).toStrictEqual([]);
        expect(blocking.ports.callsOf("Note")).toStrictEqual([]);
        expect(
          blocking.ports.callsOf("Signal").map((call) => call.request.signal)
        ).toStrictEqual([
          { _tag: "Answered", kind: "question", answer: answeredRich(PICKED) },
        ]);
      })
  );
});
