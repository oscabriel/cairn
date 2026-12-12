import {
  PROPOSE_PLAN_TOOL,
  ProposedPlan,
  TODO_WRITE_TOOL,
  TodoList,
} from "@cairn/domain/PlanTools";
import type { TodoItem } from "@cairn/domain/PlanTools";
import type {
  Extension,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import { Result } from "effect";
import type { Schema } from "effect";

import { errorResult } from "./CodingTools.ts";
import { toolArgumentsDecoder, toolParameters } from "./SchemaParams.ts";

export const PLAN_TOOLS_EXTENSION = "cairn.plan-tools";

export const PROPOSE_PLAN_DESCRIPTION = [
  "Show the user your plan as a card in the thread, with Copy and Implement, and end your turn.",
  "Use it when the user asks for a plan, and to finish a turn in plan mode, where edits, commands and delegation are refused.",
  "Write the whole plan in markdown: what will change, in what order, and how the result will be checked.",
  "Do not repeat the plan in a reply: the card is the answer. Implement switches plan mode off and asks you to carry the plan out.",
].join(" ");

export const TODO_WRITE_DESCRIPTION = [
  "Keep a todo list of the steps of the work in hand, shown to the user as a live checklist in the thread and the work panel.",
  "Use it for work of three or more steps. Each call replaces the whole list: send every step each time, with the ones already completed.",
  "Mark a step in_progress when you start it and completed as soon as it is done, keep one step in_progress at a time, and add steps you find along the way.",
].join(" ");

export const PROPOSED_PLAN_TEXT = (title: string) =>
  `The plan "${title}" is shown to the user on a card with Copy and Implement, and your turn ends here. Implement switches plan mode off and asks you to carry it out.`;

const countOf = (items: ReadonlyArray<TodoItem>, status: TodoItem["status"]) =>
  items.filter((item) => item.status === status).length;

export const todoListText = (items: ReadonlyArray<TodoItem>): string => {
  if (items.length === 0) {
    return "The todo list is now empty.";
  }

  const current = items.find((item) => item.status === "in_progress");
  const next = items.find((item) => item.status === "pending");
  const lead = `The todo list now has ${String(items.length)} ${items.length === 1 ? "step" : "steps"}, ${String(countOf(items, "completed"))} completed.`;

  if (current !== undefined) {
    return `${lead} In progress: ${current.content.trim()}`;
  }

  return next === undefined
    ? `${lead} Every step is completed.`
    : `${lead} Next: ${next.content.trim()}`;
};

const registration = <A>(
  name: string,
  description: string,
  parameters: Schema.Codec<A, unknown>,
  run: (args: A) => ToolExecutionResult
): ToolRegistration => {
  const decode = toolArgumentsDecoder(name, parameters);

  return {
    name,
    description,
    parameters: toolParameters(parameters),
    replay: "safe",
    execute: async (args: unknown) => {
      const decoded = decode(args);

      return await Promise.resolve(
        Result.isFailure(decoded)
          ? errorResult(decoded.failure.message)
          : run(decoded.success)
      );
    },
  };
};

export const proposePlanTool = registration(
  PROPOSE_PLAN_TOOL,
  PROPOSE_PLAN_DESCRIPTION,
  ProposedPlan,
  (plan) => ({
    output: [{ type: "text", text: PROPOSED_PLAN_TEXT(plan.title.trim()) }],
    control: { terminate: true },
  })
);

export const todoWriteTool = registration(
  TODO_WRITE_TOOL,
  TODO_WRITE_DESCRIPTION,
  TodoList,
  (list) => ({ output: [{ type: "text", text: todoListText(list.items) }] })
);

export const planToolsExtension: Extension = defineExtension({
  name: PLAN_TOOLS_EXTENSION,
  tools: [proposePlanTool, todoWriteTool],
});
