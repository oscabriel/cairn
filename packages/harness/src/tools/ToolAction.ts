import type { InteractionMode } from "@cairn/domain/aggregates/Thread";
import { HTML_PREVIEW_TOOL, HTML_RENDER_TOOL } from "@cairn/domain/HtmlRender";
import { PROPOSE_PLAN_TOOL, TODO_WRITE_TOOL } from "@cairn/domain/PlanTools";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  DELETE_SCHEDULED_TASK_TOOL,
  GOAL_CHECK_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  MODELS_TOOL,
  REPORT_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
  SUBAGENT_QUEUE_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBMIT_RESULT_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { THREAD_READ_TOOLS } from "@cairn/domain/ThreadReadTools";
import type { PermissionMode, Permissions } from "@cairn/domain/Types";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { Option, Schema } from "effect";

import { NODE_AGENT, NODE_VERIFY } from "../codemode/Prelude.ts";
import { GLOB, GREP, READ_FILE } from "./CodingTools.ts";

export const ToolAction = Schema.Literals(["read", "edit", "execute"]);

export type ToolAction = typeof ToolAction.Type;

export interface GatedToolSpec {
  readonly action: ToolAction;
  summarize(args: unknown): string;
}

export type GatedTools = ReadonlyMap<string, GatedToolSpec>;

export type GateOutcome = "allowed" | "ask" | "refused";

export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  READ_FILE,
  GLOB,
  GREP,
  ...THREAD_READ_TOOLS,
  TODO_WRITE_TOOL,
  PROPOSE_PLAN_TOOL,
  MODELS_TOOL,
  ASK_USER_TOOL,
  SUBAGENT_STATUS_TOOL,
  WORKFLOW_STATUS_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBAGENT_QUEUE_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_REPLY_TOOL,
  ASK_PARENT_TOOL,
  REPORT_TOOL,
  SUBMIT_RESULT_TOOL,
  HTML_PREVIEW_TOOL,
  HTML_RENDER_TOOL,
  CODEMODE_TOOL_NAME,
]);

const ACTION_OUTCOME: Readonly<
  Record<PermissionMode, Readonly<Record<ToolAction, GateOutcome>>>
> = {
  "read-only": { read: "allowed", edit: "refused", execute: "refused" },
  "approval-required": { read: "allowed", edit: "ask", execute: "ask" },
  "auto-accept-edits": { read: "allowed", edit: "allowed", execute: "ask" },
  auto: { read: "allowed", edit: "allowed", execute: "ask" },
  "full-access": { read: "allowed", edit: "allowed", execute: "allowed" },
};

const UNGATED_OUTCOME: Readonly<
  Record<PermissionMode, (toolName: string) => GateOutcome>
> = {
  "read-only": (toolName) =>
    READ_ONLY_TOOLS.has(toolName) ? "allowed" : "refused",
  "approval-required": () => "allowed",
  "auto-accept-edits": () => "allowed",
  auto: () => "allowed",
  "full-access": () => "allowed",
};

export const modeOutcome = (
  mode: PermissionMode,
  action: ToolAction
): GateOutcome => ACTION_OUTCOME[mode][action];

export const gateOutcome = (
  permissions: Permissions,
  toolName: string,
  action: Option.Option<ToolAction>
): GateOutcome =>
  Option.match(action, {
    onNone: () => UNGATED_OUTCOME[permissions.mode](toolName),
    onSome: (found) => {
      const outcome = modeOutcome(permissions.mode, found);

      return outcome === "ask" && permissions.allow.includes(toolName)
        ? "allowed"
        : outcome;
    },
  });

export const PLAN_REFUSED_TOOLS: ReadonlyArray<string> = [
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_SEND_TOOL,
  WORKFLOW_PLAN_TOOL,
  NODE_AGENT,
  NODE_VERIFY,
  SCHEDULE_TASK_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  DELETE_SCHEDULED_TASK_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  GOAL_CHECK_TOOL,
];

export const planModeRefuses = (
  interaction: InteractionMode,
  toolName: string,
  action: Option.Option<ToolAction>
): boolean =>
  interaction === "plan" &&
  Option.match(action, {
    onNone: () => PLAN_REFUSED_TOOLS.includes(toolName),
    onSome: (found) => found !== "read",
  });
