import type { InteractionMode } from "@cairn/domain/aggregates/Thread";
import {
  DELETE_SCHEDULED_TASK_TOOL,
  GOAL_CHECK_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
  WORKFLOW_PLAN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { PermissionMode, Permissions } from "@cairn/domain/Types";
import { Option, Schema } from "effect";

import { NODE_AGENT, NODE_VERIFY } from "../codemode/Prelude.ts";

export const ToolAction = Schema.Literals(["read", "edit", "execute"]);

export type ToolAction = typeof ToolAction.Type;

export interface GatedToolSpec {
  readonly action: ToolAction;
  summarize(args: unknown): string;
}

export type GatedTools = ReadonlyMap<string, GatedToolSpec>;

export const modeAutoRuns = (
  mode: PermissionMode,
  action: ToolAction
): boolean =>
  action === "read" ||
  mode === "full-access" ||
  (action === "edit" && mode !== "approval-required");

export const callNeedsApproval = (
  permissions: Permissions,
  toolName: string,
  action: ToolAction
): boolean =>
  !modeAutoRuns(permissions.mode, action) &&
  !permissions.allow.includes(toolName);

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
