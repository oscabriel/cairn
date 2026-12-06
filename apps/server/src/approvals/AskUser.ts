import { answerText } from "@cairn/client-logic/PendingRequests";
import type { Question } from "@cairn/protocol/Policy";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-ai";
import { Option, Result, Schema } from "effect";

import type {
  ApprovalPayloadState,
  ApprovalRecord,
} from "../brain/CairnDocs.ts";

export const ASK_USER_TOOL = "ask_user";

export const MAX_QUESTIONS = 9;

export const MAX_OPTIONS = 9;

export const MAX_HEADER = 80;

export const MAX_LABEL = 200;

export const MAX_TEXT = 4000;

export const QUESTION_TTL_MILLIS = 7 * 86_400_000;

export const ASK_USER_DESCRIPTION =
  "Ask the user one to nine questions and wait for the answers. Each question has a short header, the question, up to nine options (a label, an optional description, recommended: true on your pick), multiSelect when several picks make sense, and allowCustomAnswer (default true) for an answer in the user's own words. Ask only what the task and your instructions do not settle. The answers come back numbered as you asked.";

const Text = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

const OptionArgument = Schema.Struct({
  label: Text(MAX_LABEL),
  description: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(MAX_TEXT))
  ),
  recommended: Schema.optionalKey(Schema.Boolean),
});

const QuestionArgument = Schema.Struct({
  header: Text(MAX_HEADER),
  question: Text(MAX_TEXT),
  options: Schema.optionalKey(
    Schema.Array(OptionArgument).check(Schema.isMaxLength(MAX_OPTIONS))
  ),
  multiSelect: Schema.optionalKey(Schema.Boolean),
  allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
});

export const AskUserArguments = Schema.Struct({
  questions: Schema.Array(QuestionArgument).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_QUESTIONS)
  ),
});

export type AskUserArguments = typeof AskUserArguments.Type;

const decodeArguments = Schema.decodeUnknownResult(AskUserArguments);

interface OptionJson {
  [key: string]: JsonValue;
  label: string;
  description: string | null;
  recommended: boolean;
}

interface QuestionJson {
  [key: string]: JsonValue;
  header: string;
  question: string;
  options: Array<OptionJson>;
  multiSelect: boolean;
  allowCustomAnswer: boolean;
}

export interface QuestionAsk {
  readonly payload: ApprovalPayloadState;
  readonly questions: ReadonlyArray<Question>;
  readonly summary: string;
}

const SUMMARY_MAX = 300;

const summaryOf = (questions: ReadonlyArray<QuestionJson>): string => {
  const [first] = questions;
  const lead = first === undefined ? "Questions" : first.question;

  const more =
    questions.length > 1 ? ` (and ${questions.length - 1} more)` : "";

  const room = SUMMARY_MAX - more.length;

  return `${lead.length > room ? `${lead.slice(0, room - 3)}...` : lead}${more}`;
};

const questionProblem = (question: QuestionJson, n: number) => {
  if (question.options.length === 0 && !question.allowCustomAnswer) {
    return Option.some(
      `question ${n} has no options and allows no answer of the user's own`
    );
  }

  const labels = question.options.map((option) => option.label);

  if (new Set(labels).size !== labels.length) {
    return Option.some(`question ${n} offers one label twice`);
  }

  return Option.none<string>();
};

export const questionAskOf = (
  args: JsonObject
): Result.Result<QuestionAsk, string> => {
  const decoded = decodeArguments(args);

  if (Result.isFailure(decoded)) {
    return Result.fail(
      `ask_user needs one to ${MAX_QUESTIONS} questions, each with a header (at most ${MAX_HEADER} characters), the question, and at most ${MAX_OPTIONS} options with labels. ${decoded.failure.message} Call it again with arguments of that shape.`
    );
  }

  const questions = decoded.success.questions.map((question): QuestionJson => ({
    header: question.header,
    question: question.question,
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      description: option.description ?? null,
      recommended: option.recommended ?? false,
    })),
    multiSelect: question.multiSelect ?? false,
    allowCustomAnswer: question.allowCustomAnswer ?? true,
  }));

  for (const [index, question] of questions.entries()) {
    const problem = questionProblem(question, index + 1);

    if (Option.isSome(problem)) {
      return Result.fail(
        `ask_user cannot ask this: ${problem.value}. Call it again with that fixed.`
      );
    }
  }

  return Result.succeed({
    payload: { type: "questions", questions },
    questions,
    summary: summaryOf(questions),
  });
};

export interface AskUserResult {
  readonly text: string;
  readonly isError: boolean;
}

export const askUserResult = (
  record: ApprovalRecord,
  questions: ReadonlyArray<Question>
): AskUserResult => {
  const reason = Option.match(Option.fromNullOr(record.reason), {
    onNone: () => "",
    onSome: (text) => `: ${text}`,
  });

  const results: Readonly<
    Record<ApprovalRecord["status"], () => AskUserResult>
  > = {
    accepted: () => ({
      text: answerText(
        record.decidedBy?.kind === "thread" ? "parent" : "user",
        questions,
        record.answer?.answers ?? []
      ),
      isError: false,
    }),
    declined: () => ({
      text: `The user declined to answer${reason}. Go on without the answers, or ask differently.`,
      isError: true,
    }),
    expired: () => ({
      text: "The questions expired unanswered. Go on without the answers.",
      isError: true,
    }),
    pending: () => ({
      text: "The questions were left unanswered. Nothing was answered.",
      isError: true,
    }),
    cancelled: () => ({
      text: `The questions were cancelled${reason}. Nothing was answered.`,
      isError: true,
    }),
    revised: () => ({
      text: `The questions were revised${reason}. Nothing was answered.`,
      isError: true,
    }),
  };

  return results[record.status]();
};
