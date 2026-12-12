import { Schema } from "effect";

export const PROPOSE_PLAN_TOOL = "propose_plan";

export const TODO_WRITE_TOOL = "todo_write";

export const PLAN_TITLE_MAX_LENGTH = 200;

export const PLAN_MARKDOWN_MAX_LENGTH = 65_536;

export const TODO_CONTENT_MAX_LENGTH = 500;

export const TODO_MAX_ITEMS = 50;

const WrittenText = (maxLength: number) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(maxLength));

export const ProposedPlan = Schema.Struct({
  title: WrittenText(PLAN_TITLE_MAX_LENGTH).annotate({
    description: "A short name for the plan, shown at the top of its card.",
  }),
  markdown: WrittenText(PLAN_MARKDOWN_MAX_LENGTH).annotate({
    description:
      "The whole plan in Markdown: what will change, in what order, and how the result will be checked.",
  }),
});

export type ProposedPlan = typeof ProposedPlan.Type;

export const TodoStatus = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
]);

export type TodoStatus = typeof TodoStatus.Type;

export const TodoItem = Schema.Struct({
  content: WrittenText(TODO_CONTENT_MAX_LENGTH).annotate({
    description: "The step, in a short imperative sentence.",
  }),
  status: TodoStatus.annotate({
    description:
      "pending before you start it, in_progress while you work on it, completed once it is done.",
  }),
});

export type TodoItem = typeof TodoItem.Type;

export const TodoList = Schema.Struct({
  items: Schema.Array(TodoItem)
    .check(Schema.isMaxLength(TODO_MAX_ITEMS))
    .annotate({
      description:
        "Every step of the list, in order. Each call replaces the whole list, so send the steps already completed too.",
    }),
});

export type TodoList = typeof TodoList.Type;
