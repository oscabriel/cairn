import type { Question, QuestionAnswer } from "@cairn/protocol/Policy";
import { Option } from "effect";

export interface DraftAnswer {
  readonly picks: ReadonlyArray<string>;
  readonly custom: string;
}

export type DraftAnswers = Readonly<Record<string, DraftAnswer>>;

export const EMPTY_DRAFT: DraftAnswer = { picks: [], custom: "" };

export const draftKey: (index: number) => string = String;

const draftOf = (drafts: DraftAnswers, index: number): DraftAnswer =>
  drafts[draftKey(index)] ?? EMPTY_DRAFT;

const customOf = (question: Question, draft: DraftAnswer) => {
  const trimmed = draft.custom.trim();

  return question.allowCustomAnswer && trimmed.length > 0
    ? Option.some(trimmed)
    : Option.none();
};

const picksOf = (question: Question, draft: DraftAnswer) => {
  const labels = new Set(question.options.map((option) => option.label));

  return [...new Set(draft.picks)].filter((pick) => labels.has(pick));
};

export const resolveAnswer = (
  question: Question,
  draft: DraftAnswer,
  index: number
): Option.Option<QuestionAnswer> => {
  const custom = customOf(question, draft);

  if (Option.isSome(custom)) {
    return Option.some({ index, picks: [], custom: custom.value });
  }

  const picks = picksOf(question, draft);

  if (picks.length === 0) {
    return Option.none();
  }

  return Option.some({
    index,
    picks: question.multiSelect ? picks : picks.slice(0, 1),
    custom: null,
  });
};

export const setCustomAnswer = (
  question: Question,
  draft: DraftAnswer,
  custom: string
): DraftAnswer =>
  question.allowCustomAnswer
    ? { picks: custom.trim().length > 0 ? [] : draft.picks, custom }
    : draft;

export const toggleOption = (
  question: Question,
  draft: DraftAnswer,
  label: string
): DraftAnswer => {
  if (!question.multiSelect) {
    return { picks: [label], custom: "" };
  }

  const picks = [...new Set(draft.picks)];

  return {
    picks: picks.includes(label)
      ? picks.filter((pick) => pick !== label)
      : [...picks, label],
    custom: "",
  };
};

export const buildAnswers = (
  questions: ReadonlyArray<Question>,
  drafts: DraftAnswers
): Option.Option<ReadonlyArray<QuestionAnswer>> =>
  Option.all(
    questions.map((question, index) =>
      resolveAnswer(question, draftOf(drafts, index), index)
    )
  );

export const countAnswered = (
  questions: ReadonlyArray<Question>,
  drafts: DraftAnswers
): number =>
  questions.filter((question, index) =>
    Option.isSome(resolveAnswer(question, draftOf(drafts, index), index))
  ).length;

export const firstUnansweredIndex = (
  questions: ReadonlyArray<Question>,
  drafts: DraftAnswers
): number => {
  const unanswered = questions.findIndex((question, index) =>
    Option.isNone(resolveAnswer(question, draftOf(drafts, index), index))
  );

  return unanswered === -1 ? Math.max(questions.length - 1, 0) : unanswered;
};

export interface Progress {
  readonly questionIndex: number;
  readonly activeQuestion: Option.Option<Question>;
  readonly activeDraft: DraftAnswer;
  readonly picks: ReadonlyArray<string>;
  readonly custom: string;
  readonly resolvedAnswer: Option.Option<QuestionAnswer>;
  readonly usingCustomAnswer: boolean;
  readonly answeredCount: number;
  readonly isLastQuestion: boolean;
  readonly isComplete: boolean;
  readonly canAdvance: boolean;
}

export const deriveProgress = (
  questions: ReadonlyArray<Question>,
  drafts: DraftAnswers,
  questionIndex: number
): Progress => {
  const index =
    questions.length === 0
      ? 0
      : Math.max(0, Math.min(questionIndex, questions.length - 1));

  const activeQuestion = Option.fromUndefinedOr(questions[index]);
  const activeDraft = draftOf(drafts, index);

  const resolvedAnswer = Option.flatMap(activeQuestion, (question) =>
    resolveAnswer(question, activeDraft, index)
  );

  const custom = Option.match(activeQuestion, {
    onNone: () => "",
    onSome: (question) =>
      question.allowCustomAnswer ? activeDraft.custom : "",
  });

  return {
    questionIndex: index,
    activeQuestion,
    activeDraft,
    picks: Option.match(activeQuestion, {
      onNone: () => [],
      onSome: (question) => picksOf(question, activeDraft),
    }),
    custom,
    resolvedAnswer,
    usingCustomAnswer: custom.trim().length > 0,
    answeredCount: countAnswered(questions, drafts),
    isLastQuestion: index >= questions.length - 1,
    isComplete: Option.isSome(buildAnswers(questions, drafts)),
    canAdvance: Option.isSome(resolvedAnswer),
  };
};

export const pruneResolvedDrafts = <A>(
  draftsByRequest: Readonly<Record<string, A>>,
  pendingRequestIds: ReadonlyArray<string>
): Readonly<Record<string, A>> => {
  const pending = new Set(pendingRequestIds);

  const retained = Object.entries(draftsByRequest).filter(([id]) =>
    pending.has(id)
  );

  return retained.length === Object.keys(draftsByRequest).length
    ? draftsByRequest
    : Object.fromEntries(retained);
};

const DISPLACED_ANSWER_SEPARATOR = "\n\n";

export const carryDisplacedCustomAnswerIntoPrompt = (
  prompt: string,
  custom: string
): string => {
  const displaced = custom.trim();

  if (displaced.length === 0) {
    return prompt;
  }

  if (prompt.trim().length === 0) {
    return displaced;
  }

  return `${prompt.trimEnd()}${DISPLACED_ANSWER_SEPARATOR}${displaced}`;
};
