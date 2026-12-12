import { richAnswerFits, richAnswerText } from "@cairn/domain/Types";
import type { RichAnswer, RichQuestion } from "@cairn/domain/Types";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";

export interface RichAnswerState {
  readonly picks: ReadonlyArray<ReadonlyArray<string>>;
  readonly customs: ReadonlyArray<string>;
}

export type RichReply =
  | {
      readonly _tag: "Ready";
      readonly text: string;
      readonly answers: ReadonlyArray<RichAnswer>;
    }
  | { readonly _tag: "Unanswered"; readonly header: string };

export const pickedAt = (
  state: RichAnswerState,
  index: number
): ReadonlyArray<string> => state.picks[index] ?? [];

export const customAt = (state: RichAnswerState, index: number): string =>
  state.customs[index] ?? "";

const replaced = <A>(
  items: ReadonlyArray<A>,
  index: number,
  value: A,
  fill: A
): ReadonlyArray<A> =>
  Array.from({ length: Math.max(items.length, index + 1) }, (_, at) =>
    at === index ? value : (items[at] ?? fill)
  );

export const withPick = (
  state: RichAnswerState,
  questions: ReadonlyArray<RichQuestion>,
  index: number,
  label: string
): RichAnswerState => {
  const question = questions[index];

  if (question === undefined) {
    return { picks: state.picks, customs: state.customs };
  }

  if (!question.multiSelect) {
    return {
      picks: replaced(state.picks, index, [label], []),
      customs: replaced(state.customs, index, "", ""),
    };
  }

  const current = pickedAt(state, index);
  const next = current.includes(label)
    ? current.filter((picked) => picked !== label)
    : question.options
        .map((option) => option.label)
        .filter((offered) => offered === label || current.includes(offered));

  return {
    picks: replaced(state.picks, index, next, []),
    customs: state.customs,
  };
};

export const withCustom = (
  state: RichAnswerState,
  questions: ReadonlyArray<RichQuestion>,
  index: number,
  text: string
): RichAnswerState => {
  const replacesPick =
    questions[index]?.multiSelect === false && text.trim() !== "";

  return {
    picks: replacesPick ? replaced(state.picks, index, [], []) : state.picks,
    customs: replaced(state.customs, index, text, ""),
  };
};

const answerAt = (state: RichAnswerState, index: number): RichAnswer => ({
  picked: pickedAt(state, index),
  custom: Option.filter(
    Option.some(customAt(state, index).trim()),
    (text) => text !== ""
  ),
});

export const richReply = (
  questions: ReadonlyArray<RichQuestion>,
  state: RichAnswerState
): RichReply => {
  const answers = questions.map((_, index) => answerAt(state, index));
  const unanswered = questions.find(
    (question, index) => !richAnswerFits(question, answerAt(state, index))
  );

  return unanswered === undefined
    ? { _tag: "Ready", text: richAnswerText(questions, answers), answers }
    : { _tag: "Unanswered", header: unanswered.header };
};

export interface RichQuestionListConfig<Msg> {
  readonly questions: ReadonlyArray<RichQuestion>;
  readonly state: RichAnswerState;
  readonly onPick: (question: number, label: string) => Msg;
  readonly onCustom: (question: number, text: string) => Msg;
}

const OPTION = classNames(
  "flex w-full min-w-0 cursor-pointer flex-col items-start gap-(--space-0-5) rounded-(--radius-small) px-(--space-2) py-(--space-1-5) text-left break-words",
  FOCUS_RING,
  FEEDBACK_MOTION,
  HIT_HEIGHT
);

const optionRow = <Msg>(
  h: Html.H<Msg>,
  config: RichQuestionListConfig<Msg>,
  question: RichQuestion,
  index: number
) => {
  const picked = pickedAt(config.state, index);

  return question.options.map((option) => {
    const checked = picked.includes(option.label);

    return h.button
      .key(`option:${option.label}`)
      .attrs({
        type: "button",
        role: question.multiSelect ? "checkbox" : "radio",
        "aria-checked": checked ? "true" : "false",
        "aria-label": option.label,
        "aria-description":
          option.description === "" ? undefined : option.description,
      })
      .class(
        OPTION,
        checked
          ? "bg-select-3 text-ink-1"
          : "bg-select-1 text-ink-2 hover:bg-select-2 hover:text-ink-1"
      )
      .on("click", config.onPick(index, option.label))
      .children(
        h.span.class(WEIGHT_MEDIUM).children(option.label),
        option.description !== "" &&
          h.span
            .class(classNames("text-ink-3", TYPE.small))
            .children(option.description)
      );
  });
};

export const RichQuestionList = <Msg>(
  h: Html.H<Msg>,
  config: RichQuestionListConfig<Msg>
) =>
  h.div
    .attr("data-slot", "rich-questions")
    .class("flex min-w-0 flex-col gap-(--space-3)")
    .children(
      config.questions.map((question, index) =>
        h.div
          .key(`question:${String(index)}`)
          .attrs({ role: "group", "aria-label": question.header })
          .class("flex min-w-0 flex-col gap-(--space-1-5)")
          .children(
            h.p
              .class(classNames("text-ink-3", TYPE.small, WEIGHT_MEDIUM))
              .children(question.header),
            h.p.class("break-words").children(question.question),
            h.div
              .attrs({
                role: question.multiSelect ? "group" : "radiogroup",
                "aria-label": question.question,
              })
              .class("flex min-w-0 flex-col gap-(--space-1)")
              .children(optionRow(h, config, question, index)),
            question.allowCustom &&
              TextField(h, {
                ...fieldDefaults(
                  `custom-${String(index)}`,
                  `${question.header}, in your own words`,
                  customAt(config.state, index),
                  (text) => config.onCustom(index, text)
                ),
              })
          )
      )
    );
