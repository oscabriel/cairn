import {
  PROPOSE_PLAN_TOOL,
  ProposedPlan,
  TODO_WRITE_TOOL,
  TodoList,
} from "@cairn/domain/PlanTools";
import type { TodoItem } from "@cairn/domain/PlanTools";
import type { ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import { Option, Result } from "effect";
import type { Schema } from "effect";

import { readThreadBinding } from "../pi/ThreadDoc.ts";
import { errorResult } from "./CodingTools.ts";
import { toolArgumentsDecoder, toolParameters } from "./SchemaParams.ts";

export const PLAN_TOOLS_EXTENSION = "cairn.plan-tools";

export const PROPOSE_PLAN_DESCRIPTION = [
  "Show the user your plan as a card in the thread, with Copy and Implement, and end your turn.",
  "Use it when the user asks for a plan, or should agree to your approach before the work starts. It works in every permission mode and changes none.",
  "Write the whole plan in markdown: what will change, in what order, and how the result will be checked.",
  "Do not repeat the plan in a reply: the card is the answer. Implement asks you to carry the plan out under the permissions this thread has then.",
].join(" ");

export const TODO_WRITE_DESCRIPTION = [
  "Keep a todo list of the steps of the work in hand, shown to the user as a live checklist in the thread and the work panel.",
  "Use it for work of three or more steps. Each call replaces the whole list: send every step each time, with the ones already completed.",
  "Mark a step in_progress when you start it and completed as soon as it is done, keep one step in_progress at a time, and add steps you find along the way.",
].join(" ");

export const PROPOSE_PLAN_REFUSED_TEXT = (role: ThreadRole) =>
  role === "judge"
    ? `${PROPOSE_PLAN_TOOL} is not available to a judge, so nothing was shown.`
    : `${PROPOSE_PLAN_TOOL} is for top-level threads, and this thread is a ${role === "subagent" ? "subagent" : "workflow node"}, so nothing was shown and your run goes on. Put the plan in your report instead.`;

const PLANNING_ROLES: ReadonlySet<ThreadRole> = new Set(["project", "scratch"]);

export const PROPOSED_PLAN_TEXT = (title: string) =>
  `The plan "${title}" is shown to the user on a card with Copy and Implement, and your turn ends here. Implement asks you to carry it out under the permissions this thread has then.`;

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
  run: (args: A) => ToolExecutionResult,
  refusal: (
    api: ToolExecutionApi,
    context: ChordContext
  ) => Promise<Option.Option<string>> = async () =>
    await Promise.resolve(Option.none())
): ToolRegistration => {
  const decode = toolArgumentsDecoder(name, parameters);

  return {
    name,
    description,
    parameters: toolParameters(parameters),
    replay: "safe",
    execute: async (args: unknown, api, context) => {
      const refused = await refusal(api, context);

      if (Option.isSome(refused)) {
        return errorResult(refused.value);
      }

      const decoded = decode(args);

      return Result.isFailure(decoded)
        ? errorResult(decoded.failure.message)
        : run(decoded.success);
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
  }),
  async (api, context) => {
    const { role } = await readThreadBinding(api, api.conversationId, context);

    return Option.map(
      Option.filter(role, (found) => !PLANNING_ROLES.has(found)),
      PROPOSE_PLAN_REFUSED_TEXT
    );
  }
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
