import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { TodoStatus } from "@cairn/domain/PlanTools";
import { Duration, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { StatusGlyph } from "../../kit/Icons.ts";
import type { StatusMark } from "../../kit/Icons.ts";
import { brainClockTicks } from "../../queries/BrainClock.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type { TranscriptItem } from "../../queries/TranscriptWire.ts";
import { latestTodoSteps } from "./PlanArtifacts.ts";
import type { TodoStep, TodoSteps } from "./PlanArtifacts.ts";
import { formatElapsed } from "./TimeFormat.ts";
import { parseTranscriptItems } from "./TranscriptParse.ts";

export const TODO_CLOCK_MS = 1000;

export const TodoStepsMessage = UiSchema.TaggedEnum({
  Ticked: { nowMs: Schema.Finite },
});

export type TodoStepsMessage = typeof TodoStepsMessage.Type;

export const TodoStepsProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const TodoStepsModel = Schema.Struct({ nowMs: Schema.Finite });

export type TodoStepsModel = typeof TodoStepsModel.Type;

const TodoStepsDef = Html.component({
  name: "TodoStepsPanel",
  props: TodoStepsProps,
  model: TodoStepsModel,
  message: TodoStepsMessage,
  queries: {
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
  },
});

const stepsCache = new WeakMap<
  ReadonlyArray<TranscriptItem>,
  Option.Option<TodoSteps>
>();

export const todoStepsOf = (
  transcript: AsyncResult.AsyncResult<TranscriptState, unknown>
): Option.Option<TodoSteps> => {
  if (!AsyncResult.isSuccess(transcript)) {
    return Option.none();
  }

  const { items } = transcript.value;
  const held = stepsCache.get(items);

  if (held !== undefined) {
    return held;
  }

  const steps = latestTodoSteps(parseTranscriptItems(items));

  stepsCache.set(items, steps);

  return steps;
};

const isTimedRunning = (step: TodoStep): boolean =>
  step.status === "in_progress" && Option.isSome(step.startedAtMs);

export const stepTimeText = (
  step: TodoStep,
  nowMs: number
): Option.Option<string> => {
  if (step.status === "completed") {
    return Option.map(step.durationMs, formatElapsed);
  }

  return step.status === "in_progress"
    ? Option.flatMap(step.startedAtMs, (started) =>
        nowMs >= started
          ? Option.some(formatElapsed(nowMs - started))
          : Option.none()
      )
    : Option.none();
};

const STEP_LOOK: Readonly<
  Record<TodoStatus, { readonly mark: StatusMark; readonly word: string }>
> = {
  pending: { mark: "todo", word: "Pending" },
  in_progress: { mark: "busy", word: "In progress" },
  completed: { mark: "done", word: "Completed" },
};

const STEP_TEXT: Readonly<Record<TodoStatus, string>> = {
  pending: "text-ink-2",
  in_progress: "text-ink-1",
  completed: "text-ink-3",
};

export const todoClockTicks = (brainId: BrainId, millis: number) =>
  brainClockTicks(brainId, Duration.millis(millis)).pipe(
    Stream.map((nowMs) => TodoStepsMessage.Ticked({ nowMs }))
  );

const todoClock = (brainId: BrainId) =>
  Subscription.make("clock", TODO_CLOCK_MS, (millis) =>
    todoClockTicks(brainId, millis)
  );

const stepRow = (
  h: Html.H<TodoStepsMessage>,
  step: TodoStep,
  index: number,
  nowMs: number
) => {
  const time = stepTimeText(step, nowMs);
  const look = STEP_LOOK[step.status];

  return h.li
    .key(`${String(index)}:${step.content}`)
    .attrs({ "data-slot": "todo-step", "data-status": step.status })
    .class("flex min-w-0 items-start gap-(--space-2)", TYPE.small)
    .children(
      h.span
        .attr("title", look.word)
        .children(StatusGlyph(h, look.mark, "small")),
      h.span
        .class("min-w-0 flex-1 break-words", STEP_TEXT[step.status])
        .children(step.content),
      h.span.class("sr-only").children(`, ${look.word.toLowerCase()}`),
      Option.isSome(time) &&
        h.span
          .attr("data-slot", "todo-step-time")
          .class("shrink-0 text-ink-3 tabular-nums")
          .children(time.value)
    );
};

export const TodoStepsPanelNoDeps = TodoStepsDef.make({
  init: () => ({ nowMs: 0 }),
  update: {
    Ticked: ($, { nowMs }) => $.evolve({ nowMs }),
  },
  subscriptions: ($) =>
    Option.exists(todoStepsOf($.queries.transcript), (list) =>
      list.steps.some(isTimedRunning)
    )
      ? [todoClock($.props.brainId)]
      : [],
  view: (h, model) =>
    h.div.class("contents").children(
      Option.match(todoStepsOf(h.queries.transcript), {
        onNone: () => null,
        onSome: (list) => {
          const done = list.steps.filter(
            (step) => step.status === "completed"
          ).length;

          return h.section
            .attrs({ "aria-label": "Todo list", "data-slot": "todo-steps" })
            .class("flex flex-col gap-(--space-2)")
            .children(
              h.h2
                .class("text-ink-2", TYPE.small, WEIGHT_MEDIUM)
                .children(
                  `Todo list · ${String(done)} of ${String(list.steps.length)} done`
                ),
              h.ol
                .attr("aria-label", "Todo steps")
                .class("flex flex-col gap-(--space-1)")
                .children(
                  list.steps.map((step, index) =>
                    stepRow(h, step, index, model.nowMs)
                  )
                )
            );
        },
      })
    ),
});
